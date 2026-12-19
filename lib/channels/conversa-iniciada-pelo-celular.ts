import type { SupabaseClient } from "@supabase/supabase-js";

import { patchDaConversa } from "@/lib/conversations/patch-da-conversa";
import { logger } from "@/lib/logger";

/**
 * A MARCA DE QUE A CONVERSA COMEÇOU PELO CELULAR DO OPERADOR (issue #6462).
 *
 * Quando a conexão está em `quando_responder`, a primeira fala do operador pelo
 * celular não faz nascer o card — mas a conversa passou a existir por causa
 * dela. Sem esta marca, quando o contato responder o card nasceria com origem
 * `whatsapp`, como se a pessoa tivesse chegado sozinha; com ela, o nascimento
 * (que lê `conversations.metadata` na mesma consulta embutida da decisão da
 * conexão) sabe que a conversa começou pelo operador e usa
 * `whatsapp_operador`.
 *
 * Mora em `conversations.metadata` porque é estado por conversa e o Inbox já
 * projeta esse jsonb: nenhuma coluna nova. A escrita passa por `patchDaConversa`
 * (#6122), que mexe SÓ na chave deste módulo e não apaga o que os outros
 * módulos gravaram no mesmo objeto.
 */
export const CHAVE_DA_CONVERSA_INICIADA_PELO_CELULAR = "iniciada_pelo_celular";

/** A conversa começou pelo celular? Lê o jsonb sem confiar na forma. */
export function conversaIniciadaPeloCelular(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  return (metadata as Record<string, unknown>)[CHAVE_DA_CONVERSA_INICIADA_PELO_CELULAR] === true;
}

/**
 * Grava a marca na conversa. Best-effort, como todo efeito da ingestão: a
 * mensagem já está gravada e a resposta do contato ainda vai nascer o card —
 * sem a marca ele nasce com a origem normal, o que é melhor do que derrubar o
 * webhook e provocar reentrega.
 */
export async function marcarConversaIniciadaPeloCelular(
  db: SupabaseClient,
  organizationId: string,
  conversationId: string,
): Promise<boolean> {
  const resultado = await patchDaConversa(db, {
    organizationId,
    conversationId,
    gravar: { [CHAVE_DA_CONVERSA_INICIADA_PELO_CELULAR]: true },
  });
  if (!resultado.ok) {
    logger.warn("[conversa-iniciada-pelo-celular] marca não gravada (o card da resposta nasce com a origem normal)", {
      organization_id: organizationId,
      conversation_id: conversationId,
      motivo: resultado.motivo,
      ...(resultado.motivo === "falha" ? { detail: resultado.mensagem.slice(0, 120) } : {}),
    });
    return false;
  }
  return true;
}

/**
 * Tira a marca depois que o card nasceu por ela. A conversa do WhatsApp é a
 * mesma para sempre: sem isto, o contato que voltar sozinho meses depois de o
 * card ser fechado abriria outro card como `whatsapp_operador`. Best-effort: o
 * card já nasceu, e a falha só deixa a origem da próxima demanda imprecisa.
 *
 * Sai quando o card nasce (pela resposta do contato ou pela fala do celular,
 * se a conexão voltou para `na_hora`) e quando a resposta reabre o perdido
 * recente — sempre DEPOIS do fato, nunca antes da RPC. Limite conhecido: quando
 * o nascimento é recusado por outro motivo (card criado à mão antes da resposta,
 * pós-venda), a marca fica até o próximo card que nascer nesta conversa.
 */
export async function desmarcarConversaIniciadaPeloCelular(
  db: SupabaseClient,
  organizationId: string,
  conversationId: string,
): Promise<void> {
  const resultado = await patchDaConversa(db, {
    organizationId,
    conversationId,
    remover: [CHAVE_DA_CONVERSA_INICIADA_PELO_CELULAR],
  });
  if (!resultado.ok) {
    logger.warn("[conversa-iniciada-pelo-celular] marca não removida (a próxima demanda desta conversa nasceria como do operador)", {
      organization_id: organizationId,
      conversation_id: conversationId,
      motivo: resultado.motivo,
      ...(resultado.motivo === "falha" ? { detail: resultado.mensagem.slice(0, 120) } : {}),
    });
  }
}
