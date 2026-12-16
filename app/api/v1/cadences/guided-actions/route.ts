import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { getGuidedActions } from "@/lib/cadence/guided-actions";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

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
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  if (!actorUserId) {
    return fail("validation_failed", "Apenas usuarios podem consultar acoes guiadas.", 422, {
      requestId,
      headers,
    });
  }

  const url = new URL(req.url);
  const limit = Math.min(Number(url.searchParams.get("limit") || "5"), 20);

  const admin = createAdminClient();
  const result = await getGuidedActions(admin, org, actorUserId, limit);

  if (!result.ok) {
    return fail("internal", result.error, 500, { requestId, headers });
  }

  await audit({
    action: "ia.acoes_guiadas_consultadas",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence",
    resourceId: null,
    metadata: { count: result.actions.length, limit },
    requestId,
  });

  return ok(result.actions, { requestId, headers });
}
