/**
 * Busca o ai_agent configurado como agente de VOZ pra uma org
 * (ai_agents.channel = 'voice', coluna aditiva da migration 0347).
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { AGENT_CONFIG_DEFAULTS, agentConfigSchema } from "@/lib/ai/guardrails-schema";
import { byteaToBuffer, decryptKey } from "@/lib/crypto/aes_gcm";
import { logger } from "@/lib/logger";
import { aplicarReguaDoAgenteDeVoz } from "@/lib/ai/agents/regua-do-agente-de-voz";

export interface VoiceAgentConfig {
  id: string;
  systemPrompt: string;
  /** Voz e velocidade da fala (session.audio.output) e parâmetros de RAG —
   *  configuráveis por Configurações > Agente > aba Voz, com fallback pros
   *  defaults quando a organização nunca mexeu nisso. */
  voice: string;
  voiceSpeed: number;
  ragTopK: number;
  ragSimilarityThreshold: number;
  voiceModel: string;
  /** `config.agenda_na_ligacao`: a ligação recebe as ferramentas de agenda. Desligado de fábrica. */
  agendaNaLigacao: boolean;
  /**
   * Chave da OpenAI pra abrir a sessão Realtime (WebSocket cru, não passa
   * pelo AI Gateway). Vem, em ordem: credencial cadastrada em IA >
   * Credenciais pra esta org, ou env OPENAI_API_KEY do servidor.
   */
  apiKey: string;
}

/**
 * A chave OpenAI ativa e validada desta org, cadastrada em IA > Credenciais --
 * mesma tabela/decrypt que o resto do produto usa (ver lib/ai/embeddings/chave.ts,
 * que resolve o mesmo tipo de chave pra embeddings). Sem credencial de org, cai
 * na chave do .env do servidor -- nunca deixa a ligação sem chave nenhuma.
 *
 * Desempate determinístico pela mais antiga (não "a mais recente"): com duas
 * chaves cadastradas e nenhuma escolha explícita, variar sozinho no dia em que
 * alguém cadastra uma segunda é pior que sempre usar a mesma.
 */
async function resolverChaveOpenAiDaVoz(organizationId: string): Promise<string> {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("ai_provider_credentials")
      .select("api_key_encrypted, api_key_iv, api_key_tag")
      .eq("organization_id", organizationId)
      .eq("provider", "openai")
      .eq("is_active", true)
      .not("validated_at", "is", null)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (data) {
      return decryptKey({
        ciphertext: byteaToBuffer(data.api_key_encrypted),
        iv: byteaToBuffer(data.api_key_iv),
        tag: byteaToBuffer(data.api_key_tag),
      });
    }
  } catch {
    // Decrypt falhou ou a query deu erro -- cai pro .env abaixo, log já
    // aconteceu no INFO deste arquivo se aplicável; não vale a pena arriscar
    // ecoar detalhe de credencial no log do worker.
  }
  return process.env.OPENAI_API_KEY ?? "";
}

/** Monta o `VoiceAgentConfig` a partir da linha de `ai_agents`, com o mesmo parse/defaults para o ativo e para o agente escolhido pela ligação. */
async function montarVoiceAgentConfig(
  data: { id: string; system_prompt: string; config: unknown },
  organizationId: string,
): Promise<VoiceAgentConfig> {
  const cfgParsed = agentConfigSchema.safeParse({
    ...AGENT_CONFIG_DEFAULTS,
    ...((data.config ?? {}) as Record<string, unknown>),
  });
  const cfg = cfgParsed.success ? cfgParsed.data : AGENT_CONFIG_DEFAULTS;

  return {
    id: data.id,
    systemPrompt: data.system_prompt,
    voice: cfg.voice,
    voiceSpeed: cfg.voice_speed,
    voiceModel: cfg.voice_model,
    agendaNaLigacao: cfg.agenda_na_ligacao,
    ragTopK: cfg.rag_top_k,
    ragSimilarityThreshold: cfg.rag_similarity_threshold,
    apiKey: await resolverChaveOpenAiDaVoz(organizationId),
  };
}

export async function getActiveVoiceAgent(
  organizationId: string,
): Promise<VoiceAgentConfig | null> {
  const supabase = createAdminClient();
  const consulta = supabase
    .from("ai_agents")
    .select("id, system_prompt, config")
    .eq("organization_id", organizationId);
  const { data, error } = await aplicarReguaDoAgenteDeVoz(consulta)
    // #6777: queda determinística — o marcado como padrão primeiro, depois o
    // mais antigo (não existe índice único para "só um agente de voz ativo").
    .order("is_default", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;

  logger.info("[voice-agent] agente ativo escolhido como queda", {
    organizationId,
    agentId: data.id,
  });

  return montarVoiceAgentConfig(data, organizationId);
}

/**
 * Agente de voz ESPECÍFICO de uma ligação (#6029), quando `voice_calls.ai_agent_id`
 * aponta para um agente da mesma organização. Mantém a mesma régua do ativo
 * (`aplicarReguaDoAgenteDeVoz`): canal `voice`, agente ligado (`is_active = true`),
 * não pausado (`paused_at` nulo) e não arquivado (`archived_at` nulo) — agente de
 * texto, de outra organização, inativo, pausado, arquivado ou inexistente devolve
 * `null` para o worker cair no ativo (#6776).
 */
export async function getVoiceAgentById(
  organizationId: string,
  agentId: string,
): Promise<VoiceAgentConfig | null> {
  const supabase = createAdminClient();
  const consulta = supabase
    .from("ai_agents")
    .select("id, system_prompt, config")
    .eq("id", agentId)
    .eq("organization_id", organizationId);
  const { data, error } = await aplicarReguaDoAgenteDeVoz(consulta).maybeSingle();

  if (error || !data) return null;

  return montarVoiceAgentConfig(data, organizationId);
}
