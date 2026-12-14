/**
 * Atalho com resposta pronta: o primeiro clique num atalho da boas-vindas responde na hora, com um
 * texto fixo da configuração do canal, sem chamar modelo. O agente entra a partir da mensagem
 * seguinte do visitante.
 *
 * ─── De onde sai o texto ───────────────────────────────────────────────────
 *
 * SEMPRE da configuração gravada no servidor (`metadata.webchat_tema.atalhos[i].resposta`). O
 * pedido traz só o índice do atalho; o texto do corpo é a fala do VISITANTE (o rótulo) e precisa
 * ser igual ao rótulo daquele atalho. Índice que não existe, atalho sem `resposta` ou texto
 * diferente do rótulo: não há resposta pronta, e a mensagem segue o caminho comum (com IA).
 *
 * ─── Autoria ───────────────────────────────────────────────────────────────
 *
 * A linha sai pela porta de envio de todo o sistema (`sendMessageHandler`), como o menu de
 * atendimento sem IA: `sent_via = 'automation'`. É texto de quem configurou, não de um agente:
 * a conversa NÃO é presa em agente nenhum. O agente lê essa fala no histórico do atendimento
 * (saída posterior ao começo do atendimento) quando o visitante escrever de novo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import type { TemaDoChat } from "./config";

/** A resposta pronta gravada, no MESMO formato do evento do fluxo (`{ id, texto, em }`). */
export interface RespostaProntaEnviada {
  id: string;
  texto: string;
  em: string;
}

/**
 * O texto da resposta pronta do atalho `indice`, ou `null` quando este pedido não tem direito a
 * uma. `texto` é o que o visitante enviou: só vale se for o rótulo daquele atalho.
 */
export function respostaProntaDoAtalho(tema: TemaDoChat, indice: number | undefined, texto: string): string | null {
  if (indice === undefined || !Number.isInteger(indice) || indice < 0) return null;
  const atalho = (tema.atalhos ?? [])[indice];
  if (!atalho || typeof atalho.resposta !== "string") return null;
  const resposta = atalho.resposta.trim();
  if (resposta === "" || atalho.rotulo.trim() !== texto.trim()) return null;
  return resposta;
}

/**
 * Grava a resposta pronta como SAÍDA do atendimento na conversa. Devolve a linha gravada, ou
 * `null` quando o envio não saiu (o canal recusou, ou a porta de envio lançou): quem chama trata
 * `null` como "não respondi" e deixa a mensagem seguir o caminho comum. Nunca lança.
 *
 * O módulo de envio é carregado só aqui, na hora: a ingestão não o paga em toda mensagem.
 */
export async function enviarRespostaPronta(
  admin: SupabaseClient,
  p: { organizationId: string; channelSessionId: string; conversationId: string; mensagemDeEntradaId: string; texto: string },
): Promise<RespostaProntaEnviada | null> {
  try {
    const { sendMessageHandler } = await import("@/app/api/v1/messages/_handler");
    const enviada = await sendMessageHandler(
      admin,
      {
        organization_id: p.organizationId,
        // Texto fixo da configuração do canal, disparado pelo clique: uma regra, não a IA nem gente.
        actor: { type: "webhook_source", id: `webchat-resposta-pronta:${p.channelSessionId}` },
        requestId: `webchat-resposta-pronta:${p.mensagemDeEntradaId}`,
      },
      {
        conversation_id: p.conversationId,
        type: "text",
        body: p.texto,
        metadata: { webchat_resposta_pronta: true },
      } as Parameters<typeof sendMessageHandler>[2],
    );
    // O envio NÃO lança quando o canal recusa: devolve a linha com `status = 'failed'`.
    if ((enviada as unknown as { status?: string | null }).status === "failed") {
      logger.warn("webchat: resposta pronta do atalho recusada pelo envio (a mensagem segue o caminho comum)", {
        organization_id: p.organizationId,
        channel_session_id: p.channelSessionId,
      });
      return null;
    }
    return { id: enviada.id, texto: p.texto, em: enviada.sent_at };
  } catch (erro) {
    logger.warn("webchat: resposta pronta do atalho falhou (a mensagem segue o caminho comum)", {
      organization_id: p.organizationId,
      channel_session_id: p.channelSessionId,
      detail: erro instanceof Error ? erro.message.slice(0, 120) : "unknown",
    });
    return null;
  }
}
