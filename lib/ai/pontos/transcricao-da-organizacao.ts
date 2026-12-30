/**
 * QUEM OUVE O ÁUDIO DESTA ORGANIZAÇÃO, visto por uma TELA (#2189/#2190).
 *
 * A tela não decide sozinha o que o worker decide lá longe: ela roda a mesma
 * escada (`decidirTranscricao`) com as credenciais ativas da organização e os
 * knobs do `.env` do processo. Morava dentro da rota de Provedores; saiu de lá
 * quando o editor do agente passou a precisar da mesma resposta (#7022), para
 * as duas telas não montarem a pergunta cada uma do seu jeito.
 *
 * A aproximação é sobre EXISTIR chave, nunca sobre qual é: basta saber em qual
 * degrau o áudio cai. "Existe" é o critério de `resolveOrgLlmConfig`:
 * credencial ATIVA e VALIDADA da organização, ou a chave da instalação no
 * `.env` (o Google não tem chave de instalação, e `lerAmbiente` devolve `false`
 * para ele, como o runtime recusa).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { PONTO_TRANSCRICAO_DE_AUDIO } from "@/lib/ai/pontos/registro";
import type { LinhaDeBinding } from "@/lib/ai/pontos/resolver";
import { lerAmbiente } from "@/lib/instalacao/ambiente";
import {
  PROVEDOR_DE_SERVICO_COMPATIVEL,
  decidirTranscricao,
  type DecisaoDeTranscricao,
} from "@/lib/messaging/media/escada-de-transcricao";

const EXISTE = "chave-existente";

export interface CredencialParaTranscrever {
  provider: string;
  validated_at: string | null;
  /** Ausente = quem leu já filtrou as ativas. */
  is_active?: boolean;
}

export async function transcricaoDaOrganizacao(entrada: {
  padraoDaOrganizacao: { provider: string; defaultModel: string | null };
  credenciais: readonly CredencialParaTranscrever[];
  /** A linha do ponto `transcricao_de_audio`, se houver. */
  binding: LinhaDeBinding | null;
}): Promise<DecisaoDeTranscricao> {
  const { padraoDaOrganizacao: padrao, binding } = entrada;
  const chavesDaInstalacao = lerAmbiente().chavesDeProvedor;
  const chaveExiste = (provider: string): string | null =>
    entrada.credenciais.some((c) => c.provider === provider && c.is_active !== false && c.validated_at) ||
    chavesDaInstalacao[provider] === true
      ? EXISTE
      : null;
  const chaveDaConversa = chaveExiste(padrao.provider);

  return decidirTranscricao({
    // Sem modelo padrão a conversa ainda conta quando há chave: é o que o worker
    // entrega, e a OpenRouter transcreve sem depender do modelo de conversa.
    conversa:
      padrao.defaultModel !== null || chaveDaConversa !== null
        ? {
            provider: padrao.provider,
            apiKey: chaveDaConversa,
            modelId: padrao.defaultModel,
            // A base do provedor custom não é selecionada aqui; ela só muda
            // PARA ONDE a chamada vai, e este lado pergunta QUAL degrau roda.
            baseUrl: null,
          }
        : null,
    chaveOpenai: async () => chaveExiste("openai"),
    // Degrau 0: o mesmo critério do worker — binding ligado no Scribe E chave
    // do ElevenLabs existente. Sem a chave, a tela anuncia o degrau seguinte,
    // que é o que o worker de fato roda.
    elevenlabsEscolhido: async () =>
      binding?.is_enabled && binding.provider === "elevenlabs" && chaveExiste("elevenlabs")
        ? { apiKey: EXISTE, modelId: binding.model_id ?? "scribe_v1" }
        : null,
    // Degrau 0b (#4713): o serviço compatível com OpenAI que a organização
    // escolheu. Aqui a tela só precisa saber QUAL degrau vale — a chave é um
    // marcador, como no Scribe acima, e a escada recusa a escolha incompleta
    // com a frase que o cartão mostra. Sem chave `custom` utilizável, o degrau
    // não existe e o anúncio diz o degrau que o worker de fato roda.
    servicoCompativelEscolhido: async () => {
      if (!binding?.is_enabled || binding.provider !== PROVEDOR_DE_SERVICO_COMPATIVEL) return null;
      if (!chaveExiste(PROVEDOR_DE_SERVICO_COMPATIVEL)) return null;
      return {
        apiKey: EXISTE,
        baseUrl: binding.base_url,
        modelId: binding.model_id,
        languages: binding.languages ?? null,
      };
    },
  });
}

/**
 * O agente vai ficar sem ouvir áudio? É a pergunta do EDITOR do agente.
 *
 * O provedor escolhido no agente não entra de propósito: quem transcreve é a
 * escada da organização, e um agente no Gemini também recebe o áudio já em
 * texto. Leitura que falha devolve `false`: a tela se cala em vez de afirmar
 * que falta uma chave que ela não conseguiu ver.
 */
export async function agenteFicaSemOuvirAudio(
  db: SupabaseClient,
  organizationId: string,
  lido: {
    organizacao: { data: { settings?: unknown } | null; error?: unknown };
    credenciais: { data: readonly unknown[] | null; error?: unknown };
  },
): Promise<boolean> {
  if (lido.organizacao.error || !lido.organizacao.data) return false;
  if (lido.credenciais.error || !lido.credenciais.data) return false;
  const { data: binding, error } = await db
    .from("ai_purpose_bindings")
    .select("purpose, provider, credential_id, model_id, base_url, languages, is_enabled")
    .eq("organization_id", organizationId)
    .eq("purpose", PONTO_TRANSCRICAO_DE_AUDIO)
    .maybeSingle();
  if (error) return false;

  const llm = (lido.organizacao.data.settings as { llm?: Record<string, unknown> } | null)?.llm ?? {};
  const decisao = await transcricaoDaOrganizacao({
    padraoDaOrganizacao: {
      provider: typeof llm.provider === "string" ? llm.provider : "anthropic",
      defaultModel: typeof llm.default_model === "string" ? llm.default_model : null,
    },
    credenciais: lido.credenciais.data as readonly CredencialParaTranscrever[],
    binding: (binding as LinhaDeBinding | null) ?? null,
  });
  return decisao.origem === "nada";
}
