import type { SupabaseClient } from "@supabase/supabase-js";

interface ForecastResult {
  month: number;
  year: number;
  predictedRevenue: number;
  goalRevenue: number;
  pctGoal: number;
  dealsCount: number;
  avgScore: number;
  breakdownBySdr: { userId: string; userName: string; predicted: number; deals: number }[];
}

export async function generateForecast(
  admin: SupabaseClient,
  organizationId: string,
  month: number,
  year: number,
): Promise<{ ok: true; data: ForecastResult } | { ok: false; error: string }> {
  // Buscar deals abertos com score
  const { data: scores } = await admin
    .from("deal_scores")
    .select("lead_id, score")
    .eq("organization_id", organizationId);

  if (!scores?.length) {
    return { ok: true, data: { month, year, predictedRevenue: 0, goalRevenue: 0, pctGoal: 0, dealsCount: 0, avgScore: 0, breakdownBySdr: [] } };
  }

  const leadIds = scores.map((s: Record<string, unknown>) => s.lead_id as string);

  const { data: leads } = await admin
    .from("crm_leads")
    .select("id, assigned_to, custom_fields")
    .eq("organization_id", organizationId)
    .eq("status", "open")
    .in("id", leadIds);

  const scoresMap = new Map(scores.map((s: Record<string, unknown>) => [s.lead_id as string, (s.score as number) ?? 0]));

  let totalPredicted = 0;
  const sdrMap = new Map<string, { predicted: number; deals: number }>();

  for (const lead of (leads ?? [])) {
    const score = scoresMap.get(lead.id as string) ?? 0;
    const value = ((lead.custom_fields as Record<string, unknown>)?.deal_value as number) ?? 0;
    const predicted = value * score / 100;
    totalPredicted += predicted;

    const userId = (lead.assigned_to as string) ?? "unassigned";
    const existing = sdrMap.get(userId) ?? { predicted: 0, deals: 0 };
    existing.predicted += predicted;
    existing.deals += 1;
    sdrMap.set(userId, existing);
  }

  // Buscar meta do mes
  const startOfMonth = `${year}-${String(month).padStart(2, "0")}-01`;
  const { data: goals } = await admin
    .from("sdr_goals")
    .select("opportunity_goal")
    .eq("organization_id", organizationId)
    .eq("month", startOfMonth);

  const goalRevenue = (goals ?? []).reduce((sum: number, g: Record<string, unknown>) => sum + ((g.opportunity_goal as number) ?? 0), 0);

  const avgScore = scores.length > 0
    ? Math.round(scores.reduce((sum: number, s: Record<string, unknown>) => sum + ((s.score as number) ?? 0), 0) / scores.length)
    : 0;

  const breakdownBySdr = [...sdrMap.entries()].map(([userId, data]) => ({
    userId,
    userName: userId,
    predicted: Math.round(data.predicted),
    deals: data.deals,
  }));

  return {
    ok: true,
    data: {
      month,
      year,
      predictedRevenue: Math.round(totalPredicted),
      goalRevenue,
      pctGoal: goalRevenue > 0 ? Math.round((totalPredicted / goalRevenue) * 100) : 0,
      dealsCount: leads?.length ?? 0,
      avgScore,
      breakdownBySdr,
    },
  };
}
