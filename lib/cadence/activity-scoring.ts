import type { createAdminClient } from "@/lib/supabase/admin";

export interface LeadData {
  lead_id: string;
  lead_name: string;
  fit_score: number;
  last_contact_at: string | null;
  last_contact_channel: string | null;
  failed_attempts: number;
}

export interface ScoredActivity {
  activity_id: string;
  enrollment_id: string;
  lead_id: string;
  lead_name: string;
  activity_type: string;
  scheduled_for: string;
  score: number;
  factors: {
    fit: number;
    recency: number;
    timing: number;
    attempts: number;
    channel: number;
  };
}

const CHANNEL_WEIGHTS: Record<string, number> = {
  phone_call: 100,
  whatsapp: 80,
  email: 60,
  linkedin_message: 50,
  linkedin_connection: 40,
  instagram: 40,
  social_point: 30,
  research: 20,
};

function timingScore(): number {
  const now = new Date();
  const hour = now.getUTCHours() - 3;
  const h = hour < 0 ? hour + 24 : hour;
  if (h >= 9 && h <= 11) return 100;
  if (h >= 14 && h <= 16) return 90;
  if (h >= 8 && h <= 18) return 60;
  return 20;
}

function recencyScore(lastContactAt: string | null): number {
  if (!lastContactAt) return 80;
  const days = (Date.now() - new Date(lastContactAt).getTime()) / 86_400_000;
  if (days > 7) return 100;
  if (days > 3) return 70;
  if (days > 1) return 50;
  return 30;
}

function attemptsPenalty(failed: number): number {
  if (failed === 0) return 100;
  if (failed <= 2) return 60;
  if (failed <= 4) return 30;
  return 10;
}

export function scoreActivities(
  activities: Array<{
    id: string;
    enrollment_id: string;
    scheduled_for: string;
    cadence_steps: { activity_type: string } | null;
    cadence_enrollments: { lead_id: string } | null;
  }>,
  leadDataMap: Map<string, LeadData>,
): ScoredActivity[] {
  const scored: ScoredActivity[] = [];

  for (const act of activities) {
    const leadId = act.cadence_enrollments?.lead_id;
    if (!leadId) continue;
    const lead = leadDataMap.get(leadId);
    if (!lead) continue;

    const actType = act.cadence_steps?.activity_type ?? "research";

    const factors = {
      fit: Math.min(lead.fit_score, 100),
      recency: recencyScore(lead.last_contact_at),
      timing: timingScore(),
      attempts: attemptsPenalty(lead.failed_attempts),
      channel: CHANNEL_WEIGHTS[actType] ?? 30,
    };

    const score = Math.round(
      factors.fit * 0.3 +
      factors.recency * 0.2 +
      factors.timing * 0.2 +
      factors.attempts * 0.15 +
      factors.channel * 0.15,
    );

    scored.push({
      activity_id: act.id,
      enrollment_id: act.enrollment_id,
      lead_id: leadId,
      lead_name: lead.lead_name,
      activity_type: actType,
      scheduled_for: act.scheduled_for,
      score,
      factors,
    });
  }

  return scored.sort((a, b) => b.score - a.score);
}

export async function fetchLeadDataMap(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  leadIds: string[],
): Promise<Map<string, LeadData>> {
  const map = new Map<string, LeadData>();
  if (leadIds.length === 0) return map;

  const unique = [...new Set(leadIds)];

  const { data: leads } = await admin
    .from("leads")
    .select("id, name, score, custom_fields")
    .eq("organization_id", organizationId)
    .in("id", unique);

  if (!leads) return map;

  for (const lead of leads) {
    map.set(lead.id, {
      lead_id: lead.id,
      lead_name: lead.name ?? "Lead sem nome",
      fit_score: (lead.score as number) ?? 0,
      last_contact_at: null,
      last_contact_channel: null,
      failed_attempts: 0,
    });
  }

  const { data: recentActivities } = await admin
    .from("cadence_activities")
    .select("id, cadence_enrollments!inner(lead_id), status, completed_at, cadence_steps(activity_type)")
    .eq("organization_id", organizationId)
    .in("cadence_enrollments.lead_id", unique)
    .order("completed_at", { ascending: false });

  if (recentActivities) {
    for (const act of recentActivities) {
      const lid = (act.cadence_enrollments as unknown as { lead_id: string })?.lead_id;
      if (!lid) continue;
      const entry = map.get(lid);
      if (!entry) continue;

      if (act.status === "done" && act.completed_at && !entry.last_contact_at) {
        entry.last_contact_at = act.completed_at;
        entry.last_contact_channel =
          (act.cadence_steps as unknown as { activity_type: string })?.activity_type ?? null;
      }

      if (act.status === "failed") {
        entry.failed_attempts++;
      }
    }
  }

  return map;
}
