import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { handleAgentWebhook } from "@/lib/cadence/voice-agent";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Params) {
  const requestId = randomUUID();
  const { id } = await ctx.params;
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
  if (!body?.status)
    return fail("validation_failed", "Campo obrigatorio: status.", 422, { requestId, headers });

  const admin = createAdminClient();
  const result = await handleAgentWebhook(admin, org, id, body);

  if (!result.ok) return fail("not_found", result.error, 404, { requestId, headers });

  await audit({
    action: "voz_ia.resultado_recebido",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "voice_agent_call",
    resourceId: id,
    metadata: { status: body.status, qualification: body.qualification ?? null },
    requestId,
  });

  return ok({ updated: true }, { requestId, headers });
}
