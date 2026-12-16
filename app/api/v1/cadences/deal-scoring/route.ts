import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { calculateDealScore, calculateBulkDealScores } from "@/lib/cadence/deal-scoring";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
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

  try {
    const body = await req.json();
    const admin = createAdminClient();

    if (Array.isArray(body.lead_ids)) {
      const scores = await calculateBulkDealScores(admin, org, body.lead_ids);

      await audit({
        action: "cadencia.deal_score_calculated",
        organizationId: org,
        actorUserId,
        resourceType: "cadence",
        metadata: { count: scores.length, mode: "bulk" },
        requestId,
      });

      return ok({ scores }, { requestId, headers });
    }

    const leadId = body.lead_id as string;
    if (!leadId) {
      return fail("validation_failed", "lead_id ou lead_ids obrigatorio.", 422, {
        requestId,
        headers,
      });
    }

    const score = await calculateDealScore(admin, org, leadId);

    await audit({
      action: "cadencia.deal_score_calculated",
      organizationId: org,
      actorUserId,
      resourceType: "cadence",
      resourceId: leadId,
      metadata: { lead_id: leadId, score: score.score, level: score.level },
      requestId,
    });

    return ok({ score }, { requestId, headers });
  } catch (err) {
    return fail(
      "internal",
      err instanceof Error ? err.message : "Erro ao calcular deal score",
      500,
      { requestId, headers },
    );
  }
}
