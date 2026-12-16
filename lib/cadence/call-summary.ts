import type { SupabaseClient } from "@supabase/supabase-js";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";

interface CallSummaryResult {
  summary: string;
  topics: string[];
  objections: string[];
  nextSteps: string[];
  sentiment: "positivo" | "neutro" | "negativo";
}

export async function summarizeCall(
  admin: SupabaseClient,
  organizationId: string,
  callId: string,
): Promise<{ ok: true; data: CallSummaryResult } | { ok: false; error: string }> {
  const { data: call, error } = await admin
    .from("voice_calls")
    .select("id, lead_id, contact_id, transcript, summary")
    .eq("id", callId)
    .eq("organization_id", organizationId)
    .single();

  if (error || !call) return { ok: false, error: "Ligacao nao encontrada." };
  if (!call.transcript) return { ok: false, error: "Ligacao sem transcricao." };
  if (call.summary) return { ok: false, error: "Resumo ja gerado." };

  const prompt = `Analise esta transcricao de ligacao comercial e retorne um JSON com:
- summary: resumo em 2-3 frases
- topics: array de pontos discutidos (max 5)
- objections: array de objecoes levantadas pelo prospect (max 5)
- nextSteps: array de proximos passos combinados (max 3)
- sentiment: "positivo", "neutro" ou "negativo"

Transcricao:
${call.transcript}

Responda APENAS com o JSON, sem markdown.`;

  try {
    const res = await fetch("http://127.0.0.1:4000/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
        max_tokens: 1000,
      }),
    });

    if (!res.ok) return { ok: false, error: "Erro ao chamar LLM." };

    const json = await res.json();
    const content = json.choices?.[0]?.message?.content ?? "";
    const parsed: CallSummaryResult = JSON.parse(content);

    await admin
      .from("voice_calls")
      .update({ summary: parsed.summary })
      .eq("id", callId);

    await emitLeadActivity(admin, {
      organizationId,
      leadId: call.lead_id,
      contactId: call.contact_id,
      type: "cadence_activity_skipped",
      sourceModule: "voice_calls",
      sourceId: callId,
      actor: { type: "ai_agent" as const, id: "call-summary" },
      reason: "Resumo de ligacao gerado por IA",
      payload: { callId, summary: parsed.summary, sentiment: parsed.sentiment },
    });

    return { ok: true, data: parsed };
  } catch {
    return { ok: false, error: "Falha ao processar resumo." };
  }
}
