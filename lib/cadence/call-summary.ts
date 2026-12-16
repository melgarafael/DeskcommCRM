import { createAdminClient } from "@/lib/supabase/admin";

export interface CallSummary {
  summary: string;
  key_points: string[];
  next_steps: string[];
  sentiment: "positive" | "neutral" | "negative";
  duration_seconds: number;
}

export async function summarizeCall(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  activityId: string,
  transcription: string,
  durationSeconds: number,
): Promise<CallSummary> {
  const baseUrl = process.env.LLM_BASE_URL || "http://127.0.0.1:4000";
  const apiKey = process.env.LLM_API_KEY || "sk-litellm";

  const prompt = `Voce e um assistente de vendas B2B. Resuma a ligacao abaixo em portugues do Brasil.
Retorne APENAS um JSON valido: {"summary":"...","key_points":["..."],"next_steps":["..."],"sentiment":"positive"|"neutral"|"negative"}

Transcricao:
${transcription}`;

  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: "gpt-4o-mini", messages: [{ role: "user", content: prompt }], temperature: 0.3, max_tokens: 800 }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) return fallbackSummary(transcription, durationSeconds);

    const json = await res.json();
    const content = json.choices?.[0]?.message?.content ?? "";
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) return fallbackSummary(transcription, durationSeconds);

    const parsed = JSON.parse(match[0]);
    const summary: CallSummary = {
      summary: parsed.summary ?? "Resumo indisponivel.",
      key_points: Array.isArray(parsed.key_points) ? parsed.key_points : [],
      next_steps: Array.isArray(parsed.next_steps) ? parsed.next_steps : [],
      sentiment: ["positive", "neutral", "negative"].includes(parsed.sentiment) ? parsed.sentiment : "neutral",
      duration_seconds: durationSeconds,
    };

    await admin.from("cadence_activities").update({ metadata: { call_summary: summary, transcription_length: transcription.length } }).eq("id", activityId).eq("organization_id", orgId);

    return summary;
  } catch {
    return fallbackSummary(transcription, durationSeconds);
  }
}

function fallbackSummary(text: string, durationSeconds: number): CallSummary {
  const words = text.split(/\s+/).length;
  return {
    summary: `Ligacao de ${Math.round(durationSeconds / 60)} min com ${words} palavras. ${text.slice(0, 200)}...`,
    key_points: [], next_steps: [], sentiment: "neutral", duration_seconds: durationSeconds,
  };
}

export async function getCallSummary(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  activityId: string,
): Promise<CallSummary | null> {
  const { data } = await admin.from("cadence_activities").select("metadata").eq("id", activityId).eq("organization_id", orgId).single();
  if (!data?.metadata) return null;
  return ((data.metadata as Record<string, unknown>).call_summary as CallSummary) ?? null;
}
