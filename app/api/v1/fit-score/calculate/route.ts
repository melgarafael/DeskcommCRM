import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { calculateFitScore, getFitScoreLevel } from "@/lib/cadence/fit-score";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "fit_score",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body?.lead_id)
    return fail("validation_failed", "Campo obrigatorio: lead_id.", 422, { requestId, headers });

  const admin = createAdminClient();

  const { data: lead, error: leadErr } = await admin
    .from("leads")
    .select("*")
    .eq("id", body.lead_id)
    .eq("organization_id", org)
    .single();

  if (leadErr || !lead)
    return fail("not_found", "Lead nao encontrado.", 404, { requestId, headers });

  const leadData: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(lead)) {
    leadData[key] = value;
  }
  if (lead.custom_fields && typeof lead.custom_fields === "object") {
    for (const [key, value] of Object.entries(lead.custom_fields as Record<string, unknown>)) {
      leadData[key] = value;
    }
  }

  const { score, matched_rules } = await calculateFitScore(admin, org, leadData);
  const level = getFitScoreLevel(score);

  await audit({
    action: "cadencia.fit_score_calculated",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "lead",
    resourceId: body.lead_id,
    metadata: { score, level, matched_rules_count: matched_rules.length },
    requestId,
  });

  return ok({ lead_id: body.lead_id, score, level, matched_rules }, { requestId, headers });
}
