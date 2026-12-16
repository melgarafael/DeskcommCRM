import type { createAdminClient } from "@/lib/supabase/admin";

export interface DealScore {
  lead_id: string;
  score: number;
  level: "hot" | "warm" | "cold";
  factors: DealScoreFactor[];
}

interface DealScoreFactor {
  name: string;
  weight: number;
  value: number;
  contribution: number;
}

function clamp(val: number, min = 0, max = 100): number {
  return Math.min(max, Math.max(min, val));
}

function daysSince(dateStr: string): number {
  return Math.max(0, (Date.now() - new Date(dateStr).getTime()) / 86_400_000);
}

export async function calculateDealScore(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  leadId: string,
): Promise<DealScore> {
  const { data: lead } = await admin
    .from("leads")
    .select("id, score, email, phone, company_name, created_at, custom_fields")
    .eq("id", leadId)
    .eq("organization_id", orgId)
    .single();

  if (!lead) return { lead_id: leadId, score: 0, level: "cold", factors: [] };

  const { count: doneCount } = await admin.from("cadence_activities").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("status", "done");
  const { count: totalCount } = await admin.from("cadence_activities").select("id", { count: "exact", head: true }).eq("organization_id", orgId);
  const responseRate = (totalCount ?? 0) > 0 ? ((doneCount ?? 0) / (totalCount ?? 1)) * 100 : 0;

  const { data: enrollments } = await admin.from("cadence_enrollments").select("id").eq("organization_id", orgId).eq("lead_id", leadId).eq("status", "active").limit(1);
  const isActive = (enrollments?.length ?? 0) > 0;
  const ageDays = daysSince(lead.created_at);
  const fitScore = clamp((lead.score as number) ?? 0);

  let profileFilled = 0;
  if (lead.email) profileFilled++;
  if (lead.phone) profileFilled++;
  if (lead.company_name) profileFilled++;
  const cf = (lead.custom_fields as Record<string, unknown>) ?? {};
  if (cf.linkedin_url) profileFilled++;
  if (cf.industry) profileFilled++;
  const profileCompleteness = Math.round((profileFilled / 5) * 100);

  const engagementScore = clamp(responseRate);
  const recencyScore = clamp(ageDays <= 7 ? 100 : ageDays <= 30 ? 60 : ageDays <= 90 ? 30 : 10);
  const activityScore = clamp(isActive ? 80 : 20);

  const factors: DealScoreFactor[] = [
    { name: "Fit Score", weight: 0.25, value: fitScore, contribution: fitScore * 0.25 },
    { name: "Perfil completo", weight: 0.15, value: profileCompleteness, contribution: profileCompleteness * 0.15 },
    { name: "Engajamento", weight: 0.25, value: engagementScore, contribution: engagementScore * 0.25 },
    { name: "Recencia", weight: 0.20, value: recencyScore, contribution: recencyScore * 0.20 },
    { name: "Atividade ativa", weight: 0.15, value: activityScore, contribution: activityScore * 0.15 },
  ];

  const score = Math.round(factors.reduce((sum, f) => sum + f.contribution, 0));
  const level = score >= 70 ? "hot" : score >= 40 ? "warm" : "cold";
  return { lead_id: leadId, score, level, factors };
}

export async function calculateBulkDealScores(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  leadIds: string[],
): Promise<DealScore[]> {
  const results: DealScore[] = [];
  for (const id of leadIds) results.push(await calculateDealScore(admin, orgId, id));
  return results.sort((a, b) => b.score - a.score);
}
