/**
 * Valida no servidor o par selecionado no composer. Nunca confiar nas opções
 * exibidas pelo navegador: cada requisição verifica organização/credencial/modelo.
 * Não grava settings.llm nem altera as configurações de atendimento da empresa.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { ehProvedorSuportado, PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";

export interface EscolhaDoAssistente {
  provider: string;
  model: string;
}
export type ResultadoDaEscolha = "permitida" | "invalida" | "indisponivel";

/** Uma falha de leitura não prova que a empresa desconectou a credencial. */
async function consultarComUmaRetentativa<T>(
  consulta: () => PromiseLike<{ data: T; error: unknown }>,
): Promise<{ data: T; error: unknown }> {
  let resultado: { data: T; error: unknown } | undefined;
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      resultado = await consulta();
      if (!resultado.error) return resultado;
    } catch (error) {
      resultado = { data: null as T, error };
    }
  }
  return resultado!;
}

export async function escolhaPermitida(
  orgId: string,
  escolha: EscolhaDoAssistente,
): Promise<ResultadoDaEscolha> {
  if (!ehProvedorSuportado(escolha.provider)) return "invalida";
  const db = createAdminClient();
  const { data: credenciais, error: erroCredencial } = await consultarComUmaRetentativa(() =>
    db
      .from("ai_provider_credentials")
      .select("id, models_available")
      .eq("organization_id", orgId)
      .eq("provider", escolha.provider)
      .eq("is_active", true)
      .not("validated_at", "is", null)
      .limit(1),
  );
  if (erroCredencial) return "indisponivel";
  if (!credenciais?.length) return "invalida";

  if (escolha.provider === PROVEDOR_POR_ASSINATURA) {
    // Lista já espelhada pela API existente /api/v1/ai/providers, por empresa.
    const disponiveis = credenciais[0]?.models_available;
    return Array.isArray(disponiveis) && disponiveis.includes(escolha.model)
      ? "permitida"
      : "invalida";
  }
  const { data: modelos, error: erroModelo } = await consultarComUmaRetentativa(() =>
    db
      .from("ai_models")
      .select("model_id")
      .eq("provider", escolha.provider)
      .eq("model_id", escolha.model)
      .eq("supports_tools", true)
      .is("deprecated_at", null)
      .limit(1),
  );
  if (erroModelo) return "indisponivel";
  return modelos?.length ? "permitida" : "invalida";
}
