import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { summarizeCall } from "@/lib/cadence/call-summary";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id: callId } = await params;
  const admin = createAdminClient();

  const result = await summarizeCall(admin, org, callId);

  if (!result.ok)
    return fail("internal", result.error, 400, { requestId, headers });

  await audit({
    action: "voz.resumo_gerado",
    organizationId: org,
    actorUserId: auth.actor.type === "user" ? auth.actor.id : null,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "voice_call",
    resourceId: callId,
    metadata: { sentiment: result.data.sentiment },
    requestId,
  });

  return ok(result.data, { requestId, headers });
}
