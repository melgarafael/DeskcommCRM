/**
 * Pendência na pausa — a mensagem do cliente cujo turno foi PULADO porque a
 * conversa estava com a equipe (#5593).
 *
 * ## O buraco
 *
 * Com o lead em passagem para humano, o turno de resposta (`inbound_turn`) vira
 * no-op logo no começo (`isLeadInHandoff`, lib/agent-engine/agent/inbound-turn.ts).
 * Nada guardava que aquela mensagem ficou sem resposta. Na devolução, a
 * retomada (`retomada-ao-devolver.ts`) via "o cliente falou por último" e
 * saía com `ultima_fala_nao_e_da_equipe`, contando com um turno de resposta que
 * já tinha sido descartado. Ninguém respondia até o cliente escrever de novo.
 *
 * ## O desenho
 *
 * O turno pulado grava em `conversations.metadata` o ponteiro para o próprio
 * job (a mensagem e o evento) e a hora do banco. A devolução lê o marcador e
 * separa os dois casos que antes caíam no mesmo motivo:
 *
 *   - cliente por último, turno RODOU: é a mensagem que causou a passagem.
 *     Continua pulando (o agente escalaria de novo no mesmo segundo);
 *   - cliente por último, turno PULADO pela pausa: o marcador é posterior à
 *     mensagem. É pendência, e o turno dela volta para a fila.
 *
 * O mesmo marcador nasce também no banco: quem assume cancela o turno que ainda
 * estava na fila, e `fn_interromper_turnos_ao_assumir` (migration 9721, #6249) grava
 * a mensagem dele neste formato. Mudou a chave ou o formato aqui, muda lá.
 *
 * O marcador nunca precisa ser limpo: ele só vale quando é mais novo que a
 * última mensagem do cliente E essa mensagem ainda é a última da conversa.
 * Qualquer fala depois dela (da equipe, da IA, ou um turno que rodou) o
 * invalida sozinha.
 */
import type pg from "pg";

import { instanteDoBanco } from "@/lib/tempo/agora";

/** Chave em `conversations.metadata`. */
export const CHAVE_PENDENCIA_NA_PAUSA = "inbound_pendente_na_pausa";

/**
 * Idade máxima da mensagem pendente. É a janela de atendimento do WhatsApp: depois
 * de 24 h sem mensagem do cliente, só sai modelo aprovado, e uma resposta de
 * modelo de linguagem a um pedido de dias atrás sai fora de contexto (medido no
 * relato: uma devolução em massa pegou mensagens de 12 dias).
 */
export const IDADE_MAXIMA_DA_PENDENCIA_MS = 24 * 60 * 60 * 1000;

export interface PendenciaNaPausa {
  inboundMessageId: string;
  crmEventId: string;
  /** Quando o turno foi pulado (relógio do banco). */
  em: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lê o marcador de `conversations.metadata` sem confiar na forma. */
export function lerPendenciaNaPausa(metadata: unknown): PendenciaNaPausa | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const bruto = (metadata as Record<string, unknown>)[CHAVE_PENDENCIA_NA_PAUSA];
  if (typeof bruto !== "object" || bruto === null) return null;
  const { inbound_message_id: msg, crm_event_id: evento, at } = bruto as Record<string, unknown>;
  if (typeof msg !== "string" || !UUID.test(msg)) return null;
  if (typeof evento !== "string" || !UUID.test(evento)) return null;
  const em = instanteDoBanco(at);
  if (em === null) return null;
  return { inboundMessageId: msg, crmEventId: evento, em: new Date(em) };
}

/**
 * Grava o marcador quando o turno de uma mensagem do cliente é pulado pela
 * pausa. Só o `inbound_turn` responde a uma mensagem do cliente; os outros
 * kinds que passam pelo mesmo veto não deixam pendência.
 *
 * Erro propaga: sem o marcador, a mensagem volta a ficar sem resposta na
 * devolução, e a fila re-tenta o job.
 */
export async function marcarPendenciaNaPausa(
  db: Pick<pg.Pool, "query">,
  job: { organization_id: string; kind: string; payload: Record<string, unknown> },
): Promise<boolean> {
  if (job.kind !== "inbound_turn") return false;
  const { conversation_id: conversa, inbound_message_id: msg, crm_event_id: evento } = job.payload;
  if (typeof conversa !== "string" || typeof msg !== "string" || typeof evento !== "string") return false;
  await db.query(
    `update conversations
        set metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
              $3::text,
              jsonb_build_object('inbound_message_id', $4::text, 'crm_event_id', $5::text, 'at', now()))
      where organization_id = $1 and id = $2`,
    [job.organization_id, conversa, CHAVE_PENDENCIA_NA_PAUSA, msg, evento],
  );
  return true;
}

export type SituacaoDaPendencia = "nenhuma" | "recente" | "antiga";

/**
 * A última mensagem do cliente ficou sem resposta por causa da pausa?
 *
 * `ultimaDoClienteEm` é o `created_at` da última mensagem da conversa, que o
 * chamador já sabe ser do cliente. O marcador precisa ser POSTERIOR a ela: um
 * marcador mais velho é de uma pausa anterior, e a mensagem de agora teve o
 * turno rodado (é a que causou a passagem).
 */
export function situacaoDaPendencia(
  pendencia: PendenciaNaPausa | null,
  ultimaDoClienteEm: Date | null,
  agora: Date,
): SituacaoDaPendencia {
  if (pendencia === null || ultimaDoClienteEm === null) return "nenhuma";
  if (pendencia.em.getTime() < ultimaDoClienteEm.getTime()) return "nenhuma";
  if (agora.getTime() - ultimaDoClienteEm.getTime() > IDADE_MAXIMA_DA_PENDENCIA_MS) return "antiga";
  return "recente";
}
