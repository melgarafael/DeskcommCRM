/**
 * A resposta manual numa conexão Zernio pode NÃO pausar a IA antes da primeira
 * resposta do contato (#6779).
 *
 * ─── O caso ────────────────────────────────────────────────────────────────
 *
 * Prospecção externa no Instagram/WhatsApp pelo Zernio: a equipe inicia a
 * conversa, e a primeira fala de acompanhamento sai pelo celular antes de o
 * contato responder. Sem esta opção, cada fala humana nessa janela chama
 * `pausarIaPorAtendimentoManual` e cala a IA por `manual_reply_silence_minutes`
 * (60 min padrão) — justamente quando a primeira resposta do contato deveria
 * acionar o agente. A opção análoga de prospecção do CRM (#5179,
 * `organizations.settings.prospeccao.nao_pausar_antes_da_primeira_resposta`)
 * não serve aqui: exige `metadata.prospecting_campaign_id` (campanha do próprio
 * CRM), e a prospecção externa não tem campanha.
 *
 * ─── A régua ───────────────────────────────────────────────────────────────
 *
 * Pula a pausa SÓ quando as duas coisas valem:
 *
 *   1. a CONEXÃO optou por isso — `channel_sessions.metadata
 *      .nao_pausar_antes_da_primeira_resposta === true` (leitura estrita: só o
 *      booleano `true`; ausente, nulo, `"true"` string ou `1` são desligado);
 *   2. a conversa ainda não recebeu resposta do contato —
 *      `conversations.last_inbound_at` nulo.
 *
 * Fora disso a pausa acontece como hoje. Falha de leitura, linha ausente,
 * erro ou exceção devolve `null` (NÃO pula): calar a IA por engano já custou
 * caro nesta casa (#534), e uma opção nova não pode reintroduzir o defeito em
 * silêncio.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/** Chave em `channel_sessions.metadata` que liga a opção (ausente = desligada). */
export const NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY =
  "nao_pausar_antes_da_primeira_resposta";

/**
 * Motivo nomeado do log quando a pausa é dispensada por esta opção.
 * Mesmo espírito do `prospeccao_sem_resposta_do_lead` (#5179).
 */
export const MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA = "conexao_sem_resposta_do_contato";

/** O metadata cru (jsonb) da conexão ligou a opção? Só o booleano `true`. */
export function naoPausarAntesDaPrimeiraRespostaLigada(metadata: unknown): boolean {
  if (metadata === null || typeof metadata !== "object") return false;
  return (
    (metadata as Record<string, unknown>)[NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY] === true
  );
}

/**
 * Devo deixar de pausar a IA nesta fala? Devolve o MOTIVO quando pula, `null`
 * quando a pausa tem de acontecer (o comportamento de sempre).
 *
 * Nunca lança: a mensagem já está gravada e a ingestão não pode cair por causa
 * de uma checagem de configuração. Qualquer leitura falha → `null` (pausa).
 */
export async function pularPausaDaConexaoAntesDaPrimeiraResposta(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    channelSessionId: string;
    conversationId: string;
  },
): Promise<string | null> {
  try {
    const { data: canal, error: erroCanal } = await admin
      .from("channel_sessions")
      .select("metadata")
      .eq("organization_id", input.organizationId)
      .eq("id", input.channelSessionId)
      .maybeSingle();
    if (erroCanal) {
      logger.warn("[zernio] leitura da opção da conexão falhou — a pausa da IA vale como antes", {
        organization_id: input.organizationId,
        channel_session_id: input.channelSessionId,
        conversation_id: input.conversationId,
        detail: erroCanal.message.slice(0, 160),
      });
      return null;
    }
    const metadata = (canal as { metadata?: unknown } | null)?.metadata;
    if (!naoPausarAntesDaPrimeiraRespostaLigada(metadata)) return null;

    const { data: conversa, error: erroConversa } = await admin
      .from("conversations")
      .select("last_inbound_at")
      .eq("organization_id", input.organizationId)
      .eq("id", input.conversationId)
      .maybeSingle();
    if (erroConversa) {
      logger.warn("[zernio] leitura da conversa falhou — a pausa da IA vale como antes", {
        organization_id: input.organizationId,
        channel_session_id: input.channelSessionId,
        conversation_id: input.conversationId,
        detail: erroConversa.message.slice(0, 160),
      });
      return null;
    }
    // Linha ausente é leitura sem resposta: pausa como hoje (fail-closed).
    if (!conversa) return null;
    const ultimaEntrada = (conversa as { last_inbound_at?: string | null }).last_inbound_at;
    if (ultimaEntrada) return null;

    logger.info("[zernio] pausa da IA dispensada — conexão optou por não pausar antes da primeira resposta", {
      organization_id: input.organizationId,
      channel_session_id: input.channelSessionId,
      conversation_id: input.conversationId,
      motivo: MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA,
    });
    return MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA;
  } catch (err) {
    logger.warn("[zernio] checagem da opção da conexão lançou — a pausa da IA vale como antes", {
      organization_id: input.organizationId,
      channel_session_id: input.channelSessionId,
      conversation_id: input.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "erro",
    });
    return null;
  }
}
