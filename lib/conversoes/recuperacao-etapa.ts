/**
 * RECUPERAÇÃO DE `lead.stage_changed` PERDIDO — a rede de segurança da CAPI
 * (gap G1 do plano Meta/CTWA).
 *
 * ─── O defeito que ela fecha ────────────────────────────────────────────────
 *
 * Os seis emissores de `lead.stage_changed` (arrastar, mover em lote, handoff,
 * agendamento, sync do agente, `moveLeadHandler`) escrevem a linha em
 * `event_log` de **fire-and-forget**: o `rpc("emit_event")` corre DEPOIS do
 * UPDATE do card, e um erro ali só vira um log — a transação do card já
 * comitou. Se o processo cair (ou a rede de PostgREST falhar) exatamente entre
 * os dois, o movimento ficou no banco mas o evento **não existiu nunca**: a
 * conversão da Meta/Google não sai, e nenhuma automação que esperava aquele
 * movimento roda. É o modo de falha silencioso que um produto self-hostado não
 * tem como monitorar sozinho.
 *
 * As mudanças de estado terminal (`lead.won`/`lead.lost`/`lead.reopened`/
 * `lead.assigned`) NUNCA se perdem: o emissor é o trigger `fn_emit_event_on_lead_change`,
 * INTRA-TRANSAÇÃO, com o UPDATE. Por isso esta varredura só cobre o estágio
 * **não terminal** de conversão (`s.is_won = false and s.is_lost = false`) — e
 * só reemite o `lead.stage_changed` que o fire-and-forget perdeu, nunca o
 * terminal (a compra de um ganho já tem o `lead.won` seguro).
 *
 * ─── O ANCORIMENTO: por que a detecção é segura ─────────────────────────────
 *
 * O sinal de "o card MUDOU de etapa" é a coluna `crm_leads.stage_changed_at`,
 * carimbada por `trg_stamp_stage_changed_at` (`fn_stamp_stage_changed_at`) em
 * **BEFORE UPDATE**, na MESMA transação do movimento — ela não se perde junto
 * com o evento de fire-and-forget. A varredura pergunta, por card num estágio
 * de conversão: "o card **moveu** para este estágio (`stage_changed_at` depois
 * do `created_at`) e **não existe** nenhuma linha `lead.stage_changed` em
 * `event_log` para este estágio num entorno de `stage_changed_at`?"
 *
 * Os dois guardas, e por que cada um:
 *
 * - `stage_changed_at > created_at` — um card **criado** num estágio de
 *   conversão tem `stage_changed_at = created_at` (o trigger de INSERT carimba
 *   os dois com o mesmo `now()`) e NUNCA emite `lead.stage_changed` (a criação
 *   é o caminho crash-safe do `lead.created`/nascimento). Sem este guarda a
 *   varredura reemitiria um evento de etapa para um card que nunca se moveu.
 * - o anti-join `not exists` — a garantia de **um emite por movimento**. Depois
 *   que a reemissão grava a linha (com `created_at = stage_changed_at`, o
 *   instante honesto do movimento), a próxima varredura a encontra no entorno
 *   e para. Um movimento perdido é recuperado exatamente uma vez. E como a
 *   reemissão só acontece quando a linha **não existe**, nenhum consumidor
 *   (CAPI, automação, follow-up) a vê duas vezes: reconstruo o estado exato
 *   que o fire-and-forget teria deixado.
 *
 * ─── O RECIPE: só o que tem custo de conversão ─────────────────────────────
 *
 * A varredura só reemite para card num estágio (não terminal) com uma regra da
 * Meta OU do Google **ligada** — o conjunto exato em que um evento perdido tem
 * custo real de CAPI e o `event-log-drain` tem consumidor
 * (`conversaoDeEtapaMeta`/`conversaoDeQualificacao`/`conversaoDeVenda`) para
 * processar. Estágio sem regra não reemite: não há conversão a perder, e
 * reemitir um `stage_changed` ali só faria a automação rodar de novo para um
 * movimento que o cliente já superou — o que esta rede não veio fazer. O
 * consumidor da Meta dedup pelo livro-razão (`ad_conversion_dispatches`), então
 * mesmo uma corrida de reemissão nunca converte a Meta duas vezes.
 *
 * Respeita a organização operante (`public.fn_org_operante`): a org parada não
 * reabre evento nem gasta conversão (spec §4); quando volta a `active` a
 * rodada seguinte a alcança.
 *
 * ─── O QUE ELA NÃO TOCA ─────────────────────────────────────────────────────
 *
 * Só grava em `public.event_log` (uma linha `pending` por movimento perdido,
 * `created_at` no instante do movimento). Quem DRENA é o `event-log-drain`
 * existente; quem envia a conversão é o consumidor de etapa já registrado. Esta
 * rede não fala com a Meta sozinha nem reescreve o card. Um `INSERT`
 * idempotente pelo anti-join: nenhum `UPDATE`/`DELETE`.
 *
 * `from_stage_id` só entra no payload quando a atividade (`crm_lead_activities`)
 * sobreviveu — o caminho comum, em que só o `emit_event` falhou. Quando o
 * crash levou a atividade junto, a chave fica de fora, e é o que os
 * consumidores esperam: a Meta lê só `to_stage_id`.
 */
import type pg from "pg";

import { logger } from "@/lib/logger";

/**
 * Quanto para trás a varredura procura janelas de perda. Uma hora dá folga ao
 * `drain` sem vazar para o histórico — a perda, se ia acontecer, aconteceu nos
 * segundos do fire-and-forget, e reemitir conversão de dias atrás só empurraria
 * dado antigo para a otimização da Meta.
 */
export const JANELA_HISTORICO_MS = 60 * 60 * 1000;

/**
 * O piso da idade do movimento: não mexer num `stage_changed_at` mais novo que
 * isto, porque o fire-and-forget (e a atividade que o acompanha) ainda podem
 * estar a caminho. Cinco minutos é muito além de qualquer caminho legítimo e
 * protege o evento que ainda vai chegar.
 */
export const PISO_DA_EDADE_MS = 5 * 60 * 1000;

/**
 * O entorno de `stage_changed_at` em que procura a linha do evento. O emissor
 * original gravou `created_at` nos segundos do movimento; 30 min cobre esse
 * caminho de sobra e ainda casa a reemissão com o movimento certo.
 */
const ENTORNO_DO_EVENTO = "30 minutes";

/** Teto por rodada — o resto fica para a seguinte. */
export const SCAN_LIMIT = 200;

export interface RecupEtapaResult {
  /** Uma linha de `event_log` recuperada nesta rodada. */
  recuperados: number;
  /** Uma entrada por organização que ganhou linha nesta rodada. */
  por_organizacao: Record<string, number>;
}

/**
 * A linha que a varredura reemite — o retrato que o retorno carrega para o log.
 * Não é a `returning` inteira, só o que a rodada precisa enxergar.
 */
interface LinhaRecuperada {
  organization_id: string;
  lead_id: string;
  move_at: string;
}

/**
 * A varredura inteira numa ÚNICA consulta: o `with cands` detecta (anti-join
 * contra `event_log`) e o `insert ... select` reemite atômico, devolvendo o
 * `returning` para a rota auditar só quando recuperou. O pool é o `pg` direto
 * (`getRequestPool`), não o PostgREST: o anti-join correlacionado pelas
 * `meta_ads_conversion_rules`/`google_ads_conversion_rules` é um `not exists`
 * que a API REST não expressa sem N+1.
 */
export async function recuperarEventosDeEtapaPerdidos(
  pool: Pick<pg.Pool, "query">,
  now: Date = new Date(),
): Promise<RecupEtapaResult> {
  const maisVelho = new Date(now.getTime() - JANELA_HISTORICO_MS).toISOString();
  const maisNovo = new Date(now.getTime() - PISO_DA_EDADE_MS).toISOString();

  const { rows } = await pool.query<LinhaRecuperada>(
    `with cands as (
       select
         l.id                as lead_id,
         l.organization_id   as organization_id,
         l.stage_id          as to_stage_id,
         l.pipeline_id       as pipeline_id,
         l.status            as status,
         l.stage_changed_at  as move_at,
         (select a.payload->>'from_stage_id'
            from public.crm_lead_activities a
           where a.lead_id = l.id
             and a.organization_id = l.organization_id
             and a.type = 'stage_changed'
             and a.payload->>'to_stage_id' = l.stage_id::text
           order by a.performed_at desc
           limit 1)         as from_stage_id
       from public.crm_leads l
       join public.crm_stages s
         on s.id = l.stage_id and s.organization_id = l.organization_id
       left join public.meta_ads_conversion_rules m
         on m.organization_id = l.organization_id and m.stage_id = l.stage_id
       left join public.google_ads_conversion_rules g
         on g.organization_id = l.organization_id and g.stage_id = l.stage_id
       where public.fn_org_operante(l.organization_id)
          and s.is_won = false and s.is_lost = false
          and (m.enabled = true or g.enabled = true)
          and l.stage_changed_at > l.created_at
          and l.stage_changed_at >= $1
          and l.stage_changed_at <= $2
          and not exists (
            select 1
              from public.event_log e
             where e.organization_id = l.organization_id
               and e.entity_kind = 'crm_lead'
               and e.entity_id = l.id
               and e.event_type = 'lead.stage_changed'
               and e.payload->>'to_stage_id' = l.stage_id::text
               and e.created_at between l.stage_changed_at - interval '${ENTORNO_DO_EVENTO}'
                                     and l.stage_changed_at + interval '${ENTORNO_DO_EVENTO}'
          )
       order by l.stage_changed_at desc
       limit ${SCAN_LIMIT}
     )
     insert into public.event_log
       (organization_id, event_type, entity_kind, entity_id, payload, metadata, created_at)
     select
       c.organization_id, 'lead.stage_changed', 'crm_lead', c.lead_id,
       jsonb_build_object(
         'to_stage_id',  c.to_stage_id::text,
         'pipeline_id',  c.pipeline_id::text,
         'status',       c.status::text
       ) || case
           -- A chave só entra quando a atividade sobreviveu com um valor de
           -- verdade: sem ela (crash que levou a atividade junto) o payload é
           -- o mínimo que os consumidores leem, e o texto nulo literal não é valor.
           when c.from_stage_id is not null
             and c.from_stage_id <> ''
             and c.from_stage_id <> 'null'
           then jsonb_build_object('from_stage_id', c.from_stage_id::text)
           else '{}'::jsonb
           end,
       jsonb_build_object('source', 'recover-lost-stage-events', 'recuperado', true),
       c.move_at
     from cands c
     returning organization_id, lead_id, move_at`,
    [maisVelho, maisNovo],
  );

  const recuperados = (rows ?? []) as LinhaRecuperada[];
  const por_organizacao: Record<string, number> = {};
  for (const r of recuperados) {
    por_organizacao[r.organization_id] = (por_organizacao[r.organization_id] ?? 0) + 1;
  }

  if (recuperados.length > 0) {
    logger.info("[recover-lost-stage-events] eventos de etapa perdidos recuperados", {
      recuperados: recuperados.length,
      por_organizacao,
    });
  }

  return { recuperados: recuperados.length, por_organizacao };
}
