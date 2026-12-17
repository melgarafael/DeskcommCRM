/**
 * O gatilho "a faixa da nota de chance de compra mudou" (#5354).
 *
 * A nota e a faixa já eram calculadas, mas a mudança de faixa não era
 * acontecimento: ninguém ficava sabendo quando o cliente passava de morno para
 * quente, e o card só andava quando alguém lembrava de arrastar. Este módulo é
 * a peça PURA do gatilho — o nome, o formato do payload e a regra de "mudou ou
 * não mudou". Quem grava é `lib/leads/score-writer.ts`, no ponto em que ele já
 * lê a faixa anterior antes do upsert.
 *
 * ═══ POR QUE A COMPARAÇÃO MORA AQUI, E NÃO NO SQL ═══
 *
 * O escritor JÁ lê a faixa anterior (é dela que sai a histerese da fórmula e o
 * carimbo de `ai_probability_band_since`). Repetir a comparação num `where` do
 * INSERT daria duas definições de "mudou" — e a que vale para o evento tem que
 * ser exatamente a que move o carimbo, senão a regra dispara numa transição que
 * o banco não registrou (ou o contrário). Aqui a decisão é uma função, testável
 * sem banco: faixa igual não é acontecimento; faixa diferente é.
 *
 * ═══ A EMISSÃO É DO BANCO (migration 9744) ═══
 *
 * `event_log` não tem CHECK de `event_type`, mas o tipo não é só uma linha na
 * lista única de gatilhos (`ENTIDADE_ESPERADA_POR_GATILHO`, em
 * `lib/schemas/webhooks.ts`): o escritor emite por `select public.emit_event`,
 * e o banco resolve `(lead.score_band_changed, crm_lead)` em
 * `fn_service_event_contact` para carimbar `service_origin`. Sem o par, o
 * `emit_event` não carimba e `fn_service_event_origin` recusa com `PT409`
 * (`service_event_origin_unsupported`): a ação de envio termina
 * `failed`/`service_boundary_stale`. `lead.score_band_changed` também está na
 * lista de tipos reservados ao servidor do `emit_event`; quem o emite é só o
 * escritor da nota. `insert into event_log` direto pularia o carimbo.
 */
import type { ScoreBand } from "@/lib/kanban/score-band";

/** O nome do gatilho no `event_log`, na regra e no rótulo da tela. */
export const GATILHO_FAIXA_MUDOU = "lead.score_band_changed";

/** A entidade que o motor hidrata para a regra: o negócio dono da nota. */
export const ENTIDADE_DO_GATILHO_DE_FAIXA = "crm_lead";

/**
 * O que o evento leva.
 *
 * `band_anterior` é `null` na PRIMEIRA nota do negócio — é a diferença entre
 * "virou quente" e "nasceu quente", e quem monta a regra precisa das duas
 * leituras para decidir se a primeira classificação também avisa. A nota viaja
 * junto porque a faixa sozinha perde a distância: 71 e 99 são os dois
 * "quente", e a mensagem para o dono do lead pode querer dizer qual dos dois.
 */
export interface MudancaDeFaixa {
  leadId: string;
  contactId: string | null;
  bandAnterior: ScoreBand | null;
  bandNova: ScoreBand;
  score: number;
}

export interface EventoDeFaixa {
  eventType: typeof GATILHO_FAIXA_MUDOU;
  entityKind: typeof ENTIDADE_DO_GATILHO_DE_FAIXA;
  entityId: string;
  payload: {
    lead_id: string;
    contact_id: string | null;
    band_anterior: ScoreBand | null;
    band_nova: ScoreBand;
    score: number;
  };
}

/**
 * O evento da mudança, ou `null` quando a faixa é a mesma.
 *
 * `null` é o caso COMUM, e não a exceção: o recálculo roda a cada turno que
 * mexe nos sinais, e a faixa só muda de vez em quando. Devolver `null` (em vez
 * de um evento com "mudou: false") é o que impede o motor de acordar regras
 * para um fato que não aconteceu — recálculo não é acontecimento.
 */
export function eventoDeMudancaDeFaixa(mudanca: MudancaDeFaixa): EventoDeFaixa | null {
  if (mudanca.bandAnterior === mudanca.bandNova) return null;
  return {
    eventType: GATILHO_FAIXA_MUDOU,
    entityKind: ENTIDADE_DO_GATILHO_DE_FAIXA,
    entityId: mudanca.leadId,
    payload: {
      lead_id: mudanca.leadId,
      contact_id: mudanca.contactId,
      band_anterior: mudanca.bandAnterior,
      band_nova: mudanca.bandNova,
      score: mudanca.score,
    },
  };
}
