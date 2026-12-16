import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { calculateDealScore } from "@/lib/cadence/deal-scoring";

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

  const url = new URL(req.url);
  const leadId = url.searchParams.get("lead_id");

  if (!leadId) {
    return fail("validation_failed", "Parametro lead_id obrigatorio.", 422, {
      requestId,
      headers,
    });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("deal_scores")
    .select("*")
    .eq("organization_id", org)
    .eq("lead_id", leadId)
    .maybeSingle();

  if (error) {
    return fail("internal", "Erro ao buscar score.", 500, { requestId, headers });
  }

  return ok(data ?? { lead_id: leadId, score: 0, factors: {} }, { requestId, headers });
}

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
  if (!body || typeof body.lead_id !== "string") {
    return fail("validation_failed", "Campo obrigatorio: lead_id.", 422, {
      requestId,
      headers,
    });
  }

  const admin = createAdminClient();
  const result = await calculateDealScore(admin, org, body.lead_id);

  if (!result.ok) {
    return fail("internal", result.error, 500, { requestId, headers });
  }

  await audit({
    action: "cadencia.deal_score_calculado",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "deal_score",
    resourceId: body.lead_id,
    metadata: { score: result.data.score, factors: result.data.factors },
    requestId,
  });

  return ok(result.data, { requestId, headers });
}
