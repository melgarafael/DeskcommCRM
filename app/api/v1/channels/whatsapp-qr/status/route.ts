import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { statusVivo } from "@/lib/channels/whatsapp-qr";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const querySchema = z.object({ session_id: z.string().uuid() });

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_whatsapp_qr" });
  if (!authz.ok) return authz.response;
  const parsed = querySchema.safeParse({ session_id: req.nextUrl.searchParams.get("session_id") });
  if (!parsed.success) return fail("invalid_request", "Informe a conexão.", 422, { requestId });
  const r = await statusVivo(createAdminClient(), {
    organizationId: authz.org.orgId,
    channelSessionId: parsed.data.session_id,
  });
  if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
  return ok(r.estado, { requestId });
}
