import { createAdminClient } from "@/lib/supabase/admin";
import { scoreActivities, fetchLeadDataMap } from "./activity-scoring";
import type { ScoredActivity } from "./activity-scoring";

export interface Recommendation {
  activity_id: string;
  enrollment_id: string;
  lead_id: string;
  lead_name: string;
  activity_type: string;
  scheduled_for: string;
  score: number;
  tip: string;
}

const STATIC_TIPS: Record<string, string> = {
  phone_call: "Ligue agora - horario comercial e o momento de maior taxa de atendimento.",
  whatsapp: "Envie uma mensagem curta e direta pelo WhatsApp. Personalize com o nome do lead.",
  email: "Envie um e-mail com assunto personalizado. Leads respondem melhor a e-mails curtos.",
  linkedin_message: "Envie uma mensagem no LinkedIn mencionando algo do perfil do lead.",
  linkedin_connection: "Conecte-se no LinkedIn com uma nota personalizada.",
  instagram: "Interaja com o conteudo do lead no Instagram antes de enviar mensagem direta.",
  social_point: "Curta ou comente uma publicacao recente do lead nas redes sociais.",
  research: "Pesquise o lead: site, LinkedIn, noticias recentes. Anote insights no CRM.",
};

function buildStaticTip(activity: ScoredActivity): string {
  return STATIC_TIPS[activity.activity_type] ?? "Execute esta atividade conforme o plano da cadencia.";
}

async function generateAiTips(
  activities: ScoredActivity[],
  orgId: string,
): Promise<Map<string, string>> {
  const tips = new Map<string, string>();

  const baseUrl = process.env.LLM_BASE_URL || "http://127.0.0.1:4000";
  const apiKey = process.env.LLM_API_KEY || "sk-litellm";

  const summaries = activities.map((a, i) =>
    `${i + 1}. Lead "${a.lead_name}" - ${a.activity_type} (score ${a.score}, agendado ${a.scheduled_for})`
  ).join("\n");

  const prompt = `Voce e um assistente de vendas B2B. Dado a lista de atividades priorizadas abaixo, gere uma dica curta (1-2 frases) para cada uma, em portugues do Brasil. Foque em COMO abordar o lead de forma eficaz. Responda APENAS um JSON array com objetos {"index": number, "tip": string}.

Atividades:
${summaries}`;

  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.7,
        max_tokens: 1000,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) return tips;

    const json = await res.json();
    const content = json.choices?.[0]?.message?.content ?? "";

    const match = content.match(/\[[\s\S]*\]/);
    if (!match) return tips;

    const parsed: Array<{ index: number; tip: string }> = JSON.parse(match[0]);
    for (const item of parsed) {
      const act = activities[item.index - 1];
      if (act && item.tip) {
        tips.set(act.activity_id, item.tip);
      }
    }
  } catch {
    // fallback silencioso - tips estaticas serao usadas
  }

  return tips;
}

export async function generateRecommendations(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  userId: string,
  limit = 5,
): Promise<Recommendation[]> {
  const { data: activities } = await admin
    .from("cadence_activities")
    .select(`
      id, enrollment_id, scheduled_for, organization_id,
      cadence_steps(activity_type),
      cadence_enrollments!inner(lead_id, user_id)
    `)
    .eq("organization_id", orgId)
    .eq("cadence_enrollments.user_id", userId)
    .in("status", ["pending", "overdue"])
    .order("scheduled_for", { ascending: true })
    .limit(50);

  if (!activities || activities.length === 0) return [];

  const leadIds = activities
    .map((a) => (a.cadence_enrollments as unknown as { lead_id: string })?.lead_id)
    .filter(Boolean) as string[];

  const leadDataMap = await fetchLeadDataMap(admin, orgId, leadIds);

  const scored = scoreActivities(
    activities.map((a) => ({
      id: a.id,
      enrollment_id: a.enrollment_id,
      scheduled_for: a.scheduled_for,
      cadence_steps: a.cadence_steps as { activity_type: string } | null,
      cadence_enrollments: a.cadence_enrollments as unknown as { lead_id: string } | null,
    })),
    leadDataMap,
  );

  const top = scored.slice(0, limit);

  const aiTips = await generateAiTips(top, orgId);

  return top.map((act) => ({
    activity_id: act.activity_id,
    enrollment_id: act.enrollment_id,
    lead_id: act.lead_id,
    lead_name: act.lead_name,
    activity_type: act.activity_type,
    scheduled_for: act.scheduled_for,
    score: act.score,
    tip: aiTips.get(act.activity_id) || buildStaticTip(act),
  }));
}
