import type { SupabaseClient } from "@supabase/supabase-js";

interface GuidedAction {
  activityId: string;
  leadId: string;
  leadName: string;
  companyName: string | null;
  activityType: string;
  score: number;
  suggestion: string;
  channel: string;
  scheduledFor: string;
}

export async function getGuidedActions(
  admin: SupabaseClient,
  organizationId: string,
  userId: string,
  limit = 5,
): Promise<{ ok: true; actions: GuidedAction[] } | { ok: false; error: string }> {
  const { data: activities, error } = await admin
    .from("cadence_activities")
    .select(`
      id, scheduled_for,
      cadence_steps!inner(activity_type, cadences!inner(name, priority)),
      cadence_enrollments!inner(lead_id, contact_id)
    `)
    .eq("organization_id", organizationId)
    .eq("status", "pending")
    .eq("assigned_to", userId)
    .order("scheduled_for", { ascending: true })
    .limit(limit * 3);

  if (error) return { ok: false, error: "Erro ao buscar atividades." };
  if (!activities?.length) return { ok: true, actions: [] };

  const leadIds = [...new Set(activities.map((a: Record<string, unknown>) =>
    (a.cadence_enrollments as Record<string, unknown>)?.lead_id as string,
  ).filter(Boolean))];

  const [leadsRes, scoresRes] = await Promise.all([
    admin.from("crm_leads").select("id, name, company_name").in("id", leadIds),
    admin.from("deal_scores").select("lead_id, score").in("lead_id", leadIds),
  ]);

  const leadsMap = new Map((leadsRes.data ?? []).map((l: Record<string, unknown>) => [l.id as string, l]));
  const scoresMap = new Map((scoresRes.data ?? []).map((s: Record<string, unknown>) => [s.lead_id as string, (s.score as number) ?? 0]));

  const scored = activities.map((a: Record<string, unknown>) => {
    const enrollment = a.cadence_enrollments as Record<string, unknown>;
    const step = a.cadence_steps as Record<string, unknown>;
    const cadence = step?.cadences as Record<string, unknown>;
    const leadId = enrollment?.lead_id as string;
    const lead = leadsMap.get(leadId);
    const dealScore = scoresMap.get(leadId) ?? 0;
    const priorityBonus = cadence?.priority === "alta" ? 20 : cadence?.priority === "media" ? 10 : 0;
    const totalScore = dealScore + priorityBonus;

    return {
      activityId: a.id as string,
      leadId,
      leadName: (lead?.name as string) ?? "Lead",
      companyName: (lead?.company_name as string) ?? null,
      activityType: (step?.activity_type as string) ?? "email",
      score: totalScore,
      channel: (step?.activity_type as string) ?? "email",
      scheduledFor: a.scheduled_for as string,
      suggestion: "",
    };
  });

  scored.sort((a: GuidedAction, b: GuidedAction) => b.score - a.score);
  const top = scored.slice(0, limit);

  // Tentar gerar sugestoes via LLM
  try {
    const prompt = `Voce e um assistente de vendas. Para cada lead abaixo, gere uma sugestao de acao em 1 frase curta em portugues.

${top.map((a: GuidedAction, i: number) => `${i + 1}. ${a.leadName}${a.companyName ? ` (${a.companyName})` : ""} - ${a.activityType} - score ${a.score}`).join("\n")}

Responda com um JSON array de strings, uma sugestao por lead. Exemplo: ["Ligar agora - abriu 2 emails ontem", "Enviar WhatsApp - respondeu rapido na ultima vez"]`;

    const res = await fetch("http://127.0.0.1:4000/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.5,
        max_tokens: 500,
      }),
    });

    if (res.ok) {
      const json = await res.json();
      const content = json.choices?.[0]?.message?.content ?? "[]";
      const suggestions: string[] = JSON.parse(content);
      for (let i = 0; i < Math.min(suggestions.length, top.length); i++) {
        top[i]!.suggestion = suggestions[i] ?? "";
      }
    }
  } catch {
    // LLM indisponivel - retorna sem sugestoes textuais
  }

  return { ok: true, actions: top };
}
