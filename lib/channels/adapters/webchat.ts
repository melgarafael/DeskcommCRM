/**
 * Adapter do chat no site (Spec 36, fatia F1).
 *
 * Burro como os irmãos: traduz formato e nada mais. Janela, cap e horário são da
 * cadeia `before_send` (`docs/doctrine/restricao-de-canal.md`).
 *
 * ─── Nenhum terceiro no envio ─────────────────────────────────────────────
 *
 * O chat não passa por plataforma nenhuma: a resposta do atendente é gravada no
 * banco pelo handler, e o widget do visitante a lê de lá. Por isso `send` não
 * faz chamada de rede — ele devolve o id que o próprio canal dá à mensagem, no
 * formato `wc:out:<uuid>` (sem a chave da sessão, que não sai no id), e o handler
 * grava esse id em `messages.external_id`.
 *
 * ─── O destinatário NÃO sai do contato ───────────────────────────────────
 *
 * Como no Telegram, o endereço é a thread: `conversations.provider_conversation_id`
 * guarda o `visitante_id`. `resolveRecipient` devolve só um marcador, para o
 * envelope ter um `to` não nulo.
 */
import { randomId } from "@/lib/random-id";
import { createAdminClient } from "@/lib/supabase/admin";

import type { ChannelAdapter, ChannelHealth, OutboundEnvelope } from "../types";
import { publicarDigitando } from "../webchat/saidas-ao-vivo";

/**
 * O marcador de destinatário deste canal. Não é o `visitante_id` de propósito:
 * `resolveRecipient` recebe o CONTATO, e o endereço vive na conversa.
 */
const DESTINO_PELA_THREAD = "provider-chat";

/** `wc:<sessão>:<visitante>:<mensagem>`, o id que a ingestão dá à mensagem do visitante. */
const ID_DA_ENTRADA = /^wc:([0-9a-f-]{36}):([0-9a-f-]{36}):/i;

export const webchatAdapter: ChannelAdapter = {
  provider: "webchat",

  resolveRecipient(): string | null {
    return DESTINO_PELA_THREAD;
  },

  /**
   * SEMPRE `true`: não há credencial de terceiro a conferir. Módulo ligado e
   * conexão ativa são conferidos nas rotas públicas e na ingestão; na saída,
   * quem barra é o handler, pelo estado da conexão.
   */
  isConfigured(): boolean {
    return true;
  },

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    if (envelope.kind !== "text") {
      // Mídia do chat não existe na F1. Recusar nomeando o motivo é melhor que
      // mandar a legenda e perder o anexo em silêncio.
      throw new Error(
        `webchat_media_not_supported: este canal ainda não envia ${envelope.kind} (fora da F1 do chat no site).`,
      );
    }
    if (!envelope.body || envelope.body.trim().length === 0) {
      throw new Error("webchat_empty_body: mensagem de texto sem corpo.");
    }
    return { externalId: `wc:out:${randomId()}` };
  },

  /**
   * "digitando…" na janela do visitante, pelo mesmo canal de push das respostas.
   *
   * O endereço sai da última mensagem dele: o `external_id` já traz a sessão e o visitante, então
   * não há segunda leitura da conversa. Sem mensagem dele, não há a quem sinalizar.
   */
  async signalTyping({ organizationId, inboundExternalId }): Promise<void> {
    const partes = ID_DA_ENTRADA.exec(inboundExternalId ?? "");
    if (!partes) return;
    await publicarDigitando(createAdminClient(), {
      organizationId,
      channelSessionId: partes[1]!,
      visitanteId: partes[2]!,
    });
  },

  /**
   * Sempre de pé, sem rede: o chat não tem terceiro para sondar. A conexão
   * ativa e o módulo ligado são conferidos nas rotas e na ingestão, então não há
   * estado de queda que esta sonda pudesse medir.
   */
  async checkHealth(): Promise<ChannelHealth> {
    return { reachable: true, status: "WORKING", detail: null };
  },

  codes: {
    notConfigured: "webchat_not_configured",
    sendFailed: "webchat_error",
    unknownError: "webchat_unknown",
  },
};
