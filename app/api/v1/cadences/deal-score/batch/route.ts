import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { batchCalculateScores } from "@/lib/cadence/deal-scoring";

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
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.lead_ids) || body.lead_ids.length === 0) {
    return fail("validation_failed", "Campo obrigatorio: lead_ids (array nao vazio).", 422, {
      requestId,
      headers,
    });
  }

  if (body.lead_ids.length > 100) {
    return fail("validation_failed", "Maximo de 100 leads por batch.", 422, {
      requestId,
      headers,
    });
  }

  const admin = createAdminClient();
  const results = await batchCalculateScores(admin, org, body.lead_ids);

  await audit({
    action: "cadencia.deal_score_batch",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "deal_score",
    resourceId: null,
    metadata: { count: results.length, requested: body.lead_ids.length },
    requestId,
  });

  return ok(results, { requestId, headers });
}
