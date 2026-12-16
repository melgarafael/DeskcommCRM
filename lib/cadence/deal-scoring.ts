import type { SupabaseClient } from "@supabase/supabase-js";

interface DealScoreResult {
  leadId: string;
  score: number;
  factors: Record<string, number>;
}

export async function calculateDealScore(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
): Promise<{ ok: true; data: DealScoreResult } | { ok: false; error: string }> {
  const [activitiesRes, enrollmentRes, fitRes, leadRes] = await Promise.all([
    admin
      .from("cadence_activities")
      .select("id", { count: "exact" })
      .eq("organization_id", organizationId)
      .eq("lead_id", leadId)
      .eq("status", "done"),
    admin
      .from("cadence_enrollments")
      .select("created_at, status")
      .eq("organization_id", organizationId)
      .eq("lead_id", leadId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from("deal_scores")
      .select("score")
      .eq("organization_id", organizationId)
      .eq("lead_id", leadId)
      .maybeSingle(),
    admin
      .from("crm_leads")
      .select("stage_id, updated_at")
      .eq("id", leadId)
      .single(),
  ]);

  const touchpoints = activitiesRes.count ?? 0;
  const touchpointsScore = Math.min(touchpoints * 3, 25);

  // Engagement: baseado em atividades concluidas vs total
  const engagementScore = Math.min(touchpoints * 4, 30);

  // Fit score: buscar de fit_score_rules se existir
  let fitScore = 0;
  const { data: fitRules } = await admin
    .from("fit_score_rules")
    .select("points")
    .eq("organization_id", organizationId);

  if (fitRules?.length) {
    const totalPoints = fitRules.reduce((sum: number, r: Record<string, unknown>) => sum + ((r.points as number) ?? 0), 0);
    fitScore = Math.min(Math.round((totalPoints / Math.max(fitRules.length * 10, 1)) * 25), 25);
  }

  // Recency: quanto mais recente a ultima atividade, maior o score
  let recencyScore = 10;
  if (leadRes.data?.updated_at) {
    const daysSince = Math.floor((Date.now() - new Date(leadRes.data.updated_at as string).getTime()) / 86400000);
    recencyScore = Math.max(20 - daysSince * 2, 0);
  }

  const totalScore = Math.min(touchpointsScore + engagementScore + fitScore + recencyScore, 100);

  const factors = {
    touchpoints: touchpointsScore,
    engagement: engagementScore,
    fit: fitScore,
    recency: recencyScore,
  };

  // Upsert
  await admin
    .from("deal_scores")
    .upsert({
      organization_id: organizationId,
      lead_id: leadId,
      score: totalScore,
      factors,
      calculated_at: new Date().toISOString(),
      model_version: "v1",
    }, { onConflict: "organization_id,lead_id" });

  return { ok: true, data: { leadId, score: totalScore, factors } };
}

export async function batchCalculateScores(
  admin: SupabaseClient,
  organizationId: string,
  leadIds: string[],
): Promise<DealScoreResult[]> {
  const results: DealScoreResult[] = [];
  for (const leadId of leadIds) {
    const r = await calculateDealScore(admin, organizationId, leadId);
    if (r.ok) results.push(r.data);
  }
  return results;
}
