/**
 * POST /api/v1/appointments/[id]/cancel
 *
 * Cancelamento é uma transição dedicada (não PATCH com status=cancelled) —
 * mesmo motivo de /leads/[id]/win e /lose: precisa de efeito colateral
 * próprio (best-effort delete no Google) e semântica de idempotência clara.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { cancelAppointmentSchema, validateRequest } from "@/lib/schemas";
import { createClient } from "@/lib/supabase/server";

import { cancelAppointmentHandler } from "../../_handler";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const { id: appointmentId } = await ctx.params;

  const authz = await requireRole("agent", { requestId, resource: "appointments" });
  if (!authz.ok) return authz.response;
  const { user: authUser, org: activeOrg } = authz;

  let input;
  try {
    input = await validateRequest(cancelAppointmentSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  const supabase = await createClient();

  try {
    const cancelled = await cancelAppointmentHandler(
      supabase,
      {
        organization_id: activeOrg.orgId,
        actor: { type: "user", id: authUser.id },
        requestId,
      },
      appointmentId,
      input.reason,
    );
    return ok(cancelled, { requestId });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { details: err.details, requestId });
    }
    throw err;
  }
}
