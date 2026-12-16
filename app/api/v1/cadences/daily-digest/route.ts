import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { gatherDigestData, formatDigestMessage } from "@/lib/cadence/daily-digest";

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
    return fail("validation_failed", "Apenas usuarios podem ver preview do digest.", 422, {
      requestId,
      headers,
    });
  }

  const admin = createAdminClient();
  const data = await gatherDigestData(admin, org, actorUserId);
  const message = formatDigestMessage(data);

  await audit({
    action: "cadencia.daily_digest_preview",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence",
    resourceId: null,
    metadata: { activities_today: data.activities_today.total },
    requestId,
  });

  return ok({ data, message }, { requestId, headers });
}
