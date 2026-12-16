import type { SupabaseClient } from "@supabase/supabase-js";

export interface DigestData {
  user_id: string;
  user_name: string;
  activities_today: {
    total: number;
    calls: number;
    emails: number;
    whatsapp: number;
    social: number;
    other: number;
  };
  leads_awaiting_action: number;
  priority_lead: { name: string; score: number; reason: string } | null;
  goal_progress: {
    current: number;
    target: number;
    percentage: number;
    on_track: boolean;
  } | null;
}

export async function gatherDigestData(
  admin: SupabaseClient,
  organizationId: string,
  userId: string,
): Promise<DigestData> {
  const todayStr = new Date().toISOString().slice(0, 10);
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayStr = yesterdayDate.toISOString().slice(0, 10);

  const { data: profile } = await admin
    .from("profiles")
    .select("full_name, name")
    .eq("id", userId)
    .single();

  const userName = profile?.full_name || profile?.name || "SDR";

  const { data: todayActivities } = await admin
    .from("cadence_activities")
    .select("id, activity_type")
    .eq("organization_id", organizationId)
    .eq("assigned_to", userId)
    .eq("status", "pending")
    .gte("scheduled_for", todayStr + "T00:00:00Z")
    .lte("scheduled_for", todayStr + "T23:59:59Z");

  const acts = todayActivities ?? [];
  const calls = acts.filter((a) => a.activity_type === "call").length;
  const emails = acts.filter((a) => a.activity_type === "email").length;
  const whatsapp = acts.filter((a) => a.activity_type === "whatsapp").length;
  const social = acts.filter((a) =>
    ["linkedin", "instagram"].includes(a.activity_type),
  ).length;
  const other = acts.length - calls - emails - whatsapp - social;

  const { count: awaitingCount } = await admin
    .from("cadence_activities")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .eq("assigned_to", userId)
    .eq("status", "pending")
    .gte("scheduled_for", yesterdayStr + "T00:00:00Z")
    .lte("scheduled_for", yesterdayStr + "T23:59:59Z");

  const { data: priorityActivity } = await admin
    .from("cadence_activities")
    .select(
      "lead_id, cadence_enrollments!inner(lead_id, crm_leads!inner(name, score))",
    )
    .eq("organization_id", organizationId)
    .eq("assigned_to", userId)
    .eq("status", "pending")
    .gte("scheduled_for", todayStr + "T00:00:00Z")
    .lte("scheduled_for", todayStr + "T23:59:59Z")
    .order("scheduled_for", { ascending: true })
    .limit(20);

  let priorityLead: DigestData["priority_lead"] = null;
  if (priorityActivity && priorityActivity.length > 0) {
    let best: { name: string; score: number } | null = null;
    for (const pa of priorityActivity) {
      const enrollment = pa.cadence_enrollments as unknown as {
        crm_leads: { name: string; score: number | null };
      };
      const lead = enrollment?.crm_leads;
      if (lead && (best === null || (lead.score ?? 0) > best.score)) {
        best = { name: lead.name, score: lead.score ?? 0 };
      }
    }
    if (best && best.score > 0) {
      priorityLead = {
        name: best.name,
        score: best.score,
        reason: "maior score com atividade hoje",
      };
    }
  }

  const currentMonth = new Date().toISOString().slice(0, 7) + "-01";
  const { data: goals } = await admin
    .from("sdr_goals")
    .select("opportunity_goal")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .eq("month", currentMonth)
    .single();

  let goalProgress: DigestData["goal_progress"] = null;
  if (goals) {
    const monthStart = currentMonth;
    const { count: wonCount } = await admin
      .from("cadence_enrollments")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq("assigned_to", userId)
      .eq("status", "won")
      .gte("created_at", monthStart);

    const current = wonCount ?? 0;
    const target = goals.opportunity_goal;
    const percentage = target > 0 ? Math.round((current / target) * 100) : 0;
    const dayOfMonth = new Date().getDate();
    const daysInMonth = new Date(
      new Date().getFullYear(),
      new Date().getMonth() + 1,
      0,
    ).getDate();
    const expectedPct = Math.round((dayOfMonth / daysInMonth) * 100);
    goalProgress = {
      current,
      target,
      percentage,
      on_track: percentage >= expectedPct - 10,
    };
  }

  return {
    user_id: userId,
    user_name: userName,
    activities_today: {
      total: acts.length,
      calls,
      emails,
      whatsapp,
      social,
      other,
    },
    leads_awaiting_action: awaitingCount ?? 0,
    priority_lead: priorityLead,
    goal_progress: goalProgress,
  };
}

export function formatDigestMessage(data: DigestData): string {
  const lines: string[] = [];

  lines.push(`Bom dia, ${data.user_name}!`);
  lines.push("");

  const { activities_today: a } = data;
  const parts: string[] = [];
  if (a.calls > 0) parts.push(`${a.calls} ligacao(oes)`);
  if (a.emails > 0) parts.push(`${a.emails} email(s)`);
  if (a.whatsapp > 0) parts.push(`${a.whatsapp} WhatsApp(s)`);
  if (a.social > 0) parts.push(`${a.social} social`);
  if (a.other > 0) parts.push(`${a.other} outra(s)`);
  lines.push(
    `Voce tem ${a.total} atividades hoje${parts.length ? ` (${parts.join(", ")})` : ""}.`,
  );

  if (data.leads_awaiting_action > 0) {
    lines.push(
      `${data.leads_awaiting_action} lead(s) responderam ontem e aguardam sua acao.`,
    );
  }

  if (data.priority_lead) {
    lines.push(
      `Lead prioritario: ${data.priority_lead.name} (score ${data.priority_lead.score} - ${data.priority_lead.reason}).`,
    );
  }

  if (data.goal_progress) {
    const g = data.goal_progress;
    const ritmo = g.on_track ? "no caminho" : "atrasado";
    lines.push(
      `Meta do mes: ${g.current}/${g.target} oportunidades (${g.percentage}%). Ritmo: ${ritmo}.`,
    );
  }

  return lines.join("\n");
}
