import type { createAdminClient } from "@/lib/supabase/admin";

export interface ForecastResult {
  period: string;
  total_leads: number;
  predicted_conversions: number;
  predicted_rate: number;
  confidence: "high" | "medium" | "low";
  by_cadence: CadenceForecast[];
}

interface CadenceForecast {
  cadence_id: string;
  cadence_name: string;
  active_leads: number;
  predicted_conversions: number;
  avg_cycle_days: number;
}

export async function generateForecast(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  periodDays = 30,
): Promise<ForecastResult> {
  const periodStart = new Date(Date.now() - periodDays * 86_400_000);

  const { data: cadences } = await admin
    .from("cadences")
    .select("id, name")
    .eq("organization_id", orgId)
    .eq("status", "active");

  if (!cadences || cadences.length === 0) {
    return { period: `${periodDays}d`, total_leads: 0, predicted_conversions: 0, predicted_rate: 0, confidence: "low", by_cadence: [] };
  }

  const cadenceIds = cadences.map((c) => c.id);

  const { data: enrollments } = await admin
    .from("cadence_enrollments")
    .select("id, cadence_id, lead_id, status, enrolled_at, finished_at")
    .eq("organization_id", orgId)
    .in("cadence_id", cadenceIds);

  if (!enrollments || enrollments.length === 0) {
    return {
      period: `${periodDays}d`, total_leads: 0, predicted_conversions: 0, predicted_rate: 0, confidence: "low",
      by_cadence: cadences.map((c) => ({ cadence_id: c.id, cadence_name: c.name, active_leads: 0, predicted_conversions: 0, avg_cycle_days: 0 })),
    };
  }

  const recentEnrollments = enrollments.filter((e) => e.enrolled_at && new Date(e.enrolled_at) >= periodStart);
  const recentFinished = enrollments.filter((e) => e.status === "finished" && e.finished_at && new Date(e.finished_at) >= periodStart);
  const historicalRate = recentEnrollments.length > 0 ? recentFinished.length / recentEnrollments.length : 0.1;
  const activeEnrollments = enrollments.filter((e) => e.status === "active");

  const byCadence: CadenceForecast[] = cadences.map((c) => {
    const ce = enrollments.filter((e) => e.cadence_id === c.id);
    const active = ce.filter((e) => e.status === "active").length;
    const finished = ce.filter((e) => e.status === "finished" && e.finished_at);
    let avgCycleDays = 14;
    if (finished.length > 0) {
      const totalDays = finished.reduce((sum, e) => sum + (new Date(e.finished_at!).getTime() - new Date(e.enrolled_at).getTime()) / 86_400_000, 0);
      avgCycleDays = Math.round(totalDays / finished.length);
    }
    const cadenceRate = ce.length > 0 ? finished.length / ce.length : historicalRate;
    return { cadence_id: c.id, cadence_name: c.name, active_leads: active, predicted_conversions: Math.round(active * cadenceRate), avg_cycle_days: avgCycleDays };
  });

  const predictedConversions = Math.round(activeEnrollments.length * historicalRate);
  let confidence: "high" | "medium" | "low" = "low";
  if (recentEnrollments.length >= 50) confidence = "high";
  else if (recentEnrollments.length >= 15) confidence = "medium";

  return { period: `${periodDays}d`, total_leads: activeEnrollments.length, predicted_conversions: predictedConversions, predicted_rate: Math.round(historicalRate * 10000) / 100, confidence, by_cadence: byCadence };
}
