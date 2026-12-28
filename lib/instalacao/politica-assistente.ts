import type { SupabaseClient } from "@supabase/supabase-js";

export const CHAVE_ATIVACAO = "ASSISTENTE_CRM_ATIVACAO";
export const POLITICAS_ASSISTENTE = ["individual", "todas", "desligado"] as const;
export type PoliticaAssistente = (typeof POLITICAS_ASSISTENTE)[number];

// Instalações anteriores não têm a chave. Falha de leitura nunca equivale à ausência.
export async function lerPoliticaAssistente(
  db: SupabaseClient,
): Promise<{ politica: PoliticaAssistente; cadastrada: boolean } | null> {
  try {
    const { data, error } = await db
      .from("platform_config")
      .select("valor")
      .eq("chave", CHAVE_ATIVACAO)
      .maybeSingle();
    if (error) return null;
    if (data === null) return { politica: "individual", cadastrada: false };
    const politica = POLITICAS_ASSISTENTE.find((p) => p === data.valor);
    return politica ? { politica, cadastrada: true } : null;
  } catch {
    return null;
  }
}
