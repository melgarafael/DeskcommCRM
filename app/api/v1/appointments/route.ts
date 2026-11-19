/**
 * GET  /api/v1/appointments — list (handler em ./_handler.ts)
 * POST /api/v1/appointments — create (handler em ./_handler.ts)
 *
 * Thin wrapper: auth + Zod + ok/fail. Lógica em listAppointmentsHandler/createAppointmentHandler.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAppointmentSchema, validateRequest, type CreateAppointmentInput } from "@/lib/schemas";
import { createClient } from "@/lib/supabase/server";

import { listAppointmentsHandler, createAppointmentHandler, type ListAppointmentsQuery } from "./_handler";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const authz = await requireRole("viewer", { requestId, resource: "appointments" });
  if (!authz.ok) return authz.response;
  const { user: authUser, org: activeOrg } = authz;

  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? undefined;
  const query: ListAppointmentsQuery = {
    status: status as ListAppointmentsQuery["status"],
    contact_id: url.searchParams.get("contact_id") ?? undefined,
    lead_id: url.searchParams.get("lead_id") ?? undefined,
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    cursor: url.searchParams.get("cursor") ?? undefined,
    limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : undefined,
  };

  const supabase = await createClient();

  try {
    const { appointments, cursor, has_more } = await listAppointmentsHandler(
      supabase,
      {
        organization_id: activeOrg.orgId,
        actor: { type: "user", id: authUser.id },
        requestId,
      },
      query,
    );
    return ok(appointments, { requestId, meta: { cursor, has_more } });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { details: err.details, requestId });
    }
    throw err;
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  // Escrita é agent+ (viewer é read-only) — mesma régua de /api/v1/leads.
  const authz = await requireRole("agent", { requestId, resource: "appointments" });
  if (!authz.ok) return authz.response;
  const { user: authUser, org: activeOrg } = authz;

  let input;
  try {
    input = await validateRequest(createAppointmentSchema, req);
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
    const appointment = await createAppointmentHandler(
      supabase,
      {
        organization_id: activeOrg.orgId,
        actor: { type: "user", id: authUser.id },
        requestId,
      },
      input as CreateAppointmentInput,
    );
    return ok(appointment, { requestId, status: 201 });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { details: err.details, requestId });
    }
    throw err;
  }
}
