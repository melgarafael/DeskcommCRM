/**
 * #6156 — A LINHA DE TEXTO SEM CORPO NÃO VIRA BALÃO.
 *
 * O histórico importado trouxe linhas `type === "text"` com `body` vazio: sem
 * mídia, sem anúncio, sem localização e sem apagamento, o balão existia só para
 * mostrar a hora. O WhatsApp não mostra mensagem vazia, e quem atende lia um
 * retângulo sem conteúdo.
 *
 * ─── Por que FILTRAR na montagem, e não `return null` dentro do balão ───────
 *
 * O fio acha a mensagem pelo `data-message-id` do balão (`ChatThread`), tanto no
 * "ir até a citada" quanto na âncora de recuperação. Uma bolha que se esconde a
 * si mesma continua sendo o alvo do clique de quem a citou, e a reação fica sem
 * lugar: o clique cai em "A mensagem original não está mais na conversa".
 *
 * Por isso a linha vazia só sai de cena quando NINGUÉM aponta para ela — sem
 * citação, sem reação e sem ser a âncora que a rolagem está tentando restaurar.
 * A remoção acontece antes de as falas virarem balão (as duas telas que desenham
 * `MessageBubble`: o fio do Inbox e o Inbox do Admin), e não dentro do balão.
 */
import type { Message } from "@/lib/types/messaging";
import { lerAnuncioDaMensagem } from "@/lib/leads/atribuicao-de-anuncio";
import { localizacaoDaMensagem } from "@/lib/messaging/localizacao";

/**
 * O balão não tem NADA para mostrar além da hora.
 *
 * Cada guarda de baixo preserva o que É conteúdo e por isso continua existindo:
 * citação (`reply_to_message_id`), apagada pelo autor (o aviso "apagada"),
 * oculta no CRM (o aviso "ocultada"), parada sem conexão (o selo do motivo),
 * falha (o motivo da falha), anúncio e localização (cartões próprios).
 */
export function balaoVazio(m: Message): boolean {
  if (m.type !== "text") return false;
  if (m.body?.trim()) return false;
  if (m.media_url || m.media_storage_path) return false;
  // Anúncio só é lido na entrada — o mesmo recorte do balão.
  if (m.direction !== "outbound" && lerAnuncioDaMensagem(m.metadata?.anuncio)) return false;
  if (localizacaoDaMensagem(m)) return false;
  if (m.reply_to_message_id) return false;
  if (m.revoked_at) return false;
  if (m.metadata?.crm_hidden_at) return false;
  // Otimista em fila não tem motivo carimbado: o selo dele é outro estado.
  const paradaSemConexao =
    m.status === "queued" && Boolean(m.metadata?.queued_reason) && !m.metadata?._optimistic;
  if (paradaSemConexao) return false;
  if (m.status === "failed") return false;
  return true;
}

/**
 * As mensagens que ainda viram balão.
 *
 * `preservar` é a âncora de rolagem da conversa: se o fio está tentando voltar a
 * uma linha vazia, esconder justamente ela faria a restauração cair no fim.
 */
export function semBaloesVazios(
  messages: readonly Message[],
  opcoes: { preservar?: string | null } = {},
): Message[] {
  /** Quem é apontado por alguém: citação (`reply_to_message_id`) ou reação. */
  const apontadas = new Set<string>();
  for (const m of messages) {
    if (m.reply_to_message_id) apontadas.add(m.reply_to_message_id);
  }
  if (opcoes.preservar) apontadas.add(opcoes.preservar);
  return messages.filter((m) => !balaoVazio(m) || apontadas.has(m.id));
}
