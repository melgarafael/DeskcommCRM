import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { initiateCall } from "@/lib/cadence/voice-call";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const body = await req.json().catch(() => null);
  if (!body?.phone_from || !body?.phone_to || !body?.lead_id)
    return fail("validation_failed", "Campos obrigatorios: lead_id, phone_from, phone_to.", 422, { requestId, headers });

  const result = await initiateCall(admin, org, {
    leadId: body.lead_id,
    contactId: body.contact_id,
    phoneFrom: body.phone_from,
    phoneTo: body.phone_to,
    enrollmentId: body.enrollment_id,
    activityId: body.activity_id,
    provider: body.provider,
    binaSmartEnabled: body.bina_smart,
  });

  if (!result.ok)
    return fail("internal", result.error, 500, { requestId, headers });

  await audit({
    action: "voz.ligacao_iniciada",
    organizationId: org,
    actorUserId: auth.actor.type === "user" ? auth.actor.id : null,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "voice_call",
    resourceId: result.id,
    metadata: { leadId: body.lead_id, provider: body.provider ?? "browser" },
    requestId,
  });

  return ok({ id: result.id }, { requestId, headers, status: 201 });
}

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const url = new URL(req.url);
  const leadId = url.searchParams.get("lead_id");
  const status = url.searchParams.get("status");
  const limit = Math.min(Number(url.searchParams.get("limit") ?? "50"), 200);
  const offset = Number(url.searchParams.get("offset") ?? "0");

  let query = admin
    .from("voice_calls")
    .select("*", { count: "exact" })
    .eq("organization_id", org)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (leadId) query = query.eq("lead_id", leadId);
  if (status) query = query.eq("status", status);

  const { data, count, error } = await query;
  if (error)
    return fail("internal", "Erro ao listar ligacoes.", 500, { requestId, headers });

  return ok({ data, total: count ?? 0 }, { requestId, headers });
}
