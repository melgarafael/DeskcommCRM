import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { launchAgentCall } from "@/lib/cadence/voice-agent";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "voice_agent_calls",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("voice_agent_calls")
    .select("*")
    .eq("organization_id", org)
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) return fail("internal", "Erro ao listar ligacoes.", 500, { requestId, headers });

  return ok(data, { requestId, headers });
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "voice_agent_calls",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body?.lead_id || !body?.script_id || !body?.phone_from || !body?.phone_to)
    return fail("validation_failed", "Campos obrigatorios: lead_id, script_id, phone_from, phone_to.", 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const result = await launchAgentCall(admin, org, body);

  if (!result.ok) return fail("internal", result.error, 500, { requestId, headers });

  await audit({
    action: "voz_ia.ligacao_iniciada",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "voice_agent_call",
    resourceId: result.call.id,
    metadata: { leadId: body.lead_id, scriptId: body.script_id },
    requestId,
  });

  return ok(result.call, { status: 201, requestId, headers });
}
