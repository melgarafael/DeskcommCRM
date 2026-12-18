/**
 * Circuito de saúde do número (F2-26; blueprint risco nº 1, achado 5.2). Tick
 * periódico que, por número/sessão, computa em janela móvel (knobs) o block rate e o
 * response rate e decide HOLD/UNHOLD de outbound — mitigação ATIVA do risco de ban.
 *
 * É um tick PRÓPRIO (runHealthLoop no main.ts), separado do watchdog (F2-14): a saúde
 * de entregabilidade é uma dimensão ORTOGONAL ao status-WORKING (um número WORKING
 * pode estar queimando). Reusa a primitiva de hold da F2-14 (enforceHolds, reason-
 * aware): o job fica retido sob QUALQUER hold e só é liberado quando NENHUM está
 * ativo — os dois nunca brigam pelo run_after. A fila RETÉM, nunca dropa (ban é
 * operação normal; segurar é não-destrutivo — o humano resolve).
 *
 * Fontes HONESTAS (só o que já é drenado/medido — nada inventado):
 *   - block rate = send_ledger.status='vetoed' (is_blocked, F2-06) / total de
 *     tentativas de outbound do número na janela. Atribuição ao número: exists em
 *     conversations (contact_id + channel_session_id) — o vínculo durável
 *     contato↔sessão no CRM, incluindo as conversas de GRUPO da mesma sessão
 *     (#2729: o envio do grupo queima o mesmo número, e o circuito é do número).
 *     É o sinal por-envio do "outbound que virou is_blocked"; contacts.is_blocked
 *     é o estado por-contato.
 *   - response rate = contatos (do número) contatados (send_ledger 'accepted') que
 *     responderam (evento ai_agent.dispatch_requested no event_log, F2-05) / contatados.
 *     ponytail: é um PROXY (janela grosseira; conversa iniciada por inbound infla o
 *     numerador) — por isso responseRateFloor nasce 0 (off, opt-in por número). Só
 *     vira circuito quando o operador o calibra com dado real; até lá é só observado.
 *
 * Estado (channel_session_health, 0012): health_hold_active + reason + held_at (base
 * do cool-down) + released_at (NULL = número novo, nunca liberado → nasce em hold).
 * Retomada: MANUAL (humano resolve o inbox_item → o próximo tick libera) ou
 * AUTOMÁTICA (cool-down decorrido E métricas recuperadas → libera e auto-resolve o
 * item). Número novo (born-held) só libera manualmente — a liberação inicial é ato
 * explícito de go-live (o gate F4-10 usa exatamente este mecanismo).
 */
import { setTimeout as sleep } from 'node:timers/promises';

import type pg from 'pg';

import { traduzir } from '@/lib/i18n/dicionario';
import { preencher } from '@/lib/i18n/idioma-do-aviso';
import { normalizarIdioma, type Idioma } from '@/lib/i18n/idiomas';
import { redeSocial } from '@/lib/channels/social/catalog';

import type { Logger } from '../obs/logger';
import { enforceHolds } from '../edge/crm/session-watchdog';
import { HEALTH_DEFAULTS, type HealthKnobs } from './defaults';

/** ref_kind do inbox_item de saúde — o discriminador do episódio (dedup) e o alvo (ref_id=session). */
export const HEALTH_HOLD_REF_KIND = 'number_health';

type HoldReason = 'go_live' | 'block_rate' | 'response_rate';

/** Mesma disciplina do normalizeError da fila: 1ª linha truncada — PII fora. */
function errMsg(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return (message.split('\n', 1)[0] ?? '').slice(0, 300);
}

/**
 * Valida o shape do jsonb de knobs (defesa em profundidade com o CHECK da 0012, que
 * só garante "é objeto"). Não-objeto → null (o load usa defaults + warn); objeto →
 * merge por campo sobre os defaults conservadores. Espelha spinning/store.ts.
 */
function parseHealthKnobs(value: unknown): HealthKnobs | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return {
    windowMs: num(o.windowMs, HEALTH_DEFAULTS.windowMs),
    blockRateThreshold: num(o.blockRateThreshold, HEALTH_DEFAULTS.blockRateThreshold),
    blockRateMinSends: num(o.blockRateMinSends, HEALTH_DEFAULTS.blockRateMinSends),
    responseRateFloor: num(o.responseRateFloor, HEALTH_DEFAULTS.responseRateFloor),
    responseRateMinSends: num(o.responseRateMinSends, HEALTH_DEFAULTS.responseRateMinSends),
    cooldownMs: num(o.cooldownMs, HEALTH_DEFAULTS.cooldownMs),
  };
}

/** Knobs efetivos do número: `channel_knobs.health_knobs` sobre os defaults. */
export async function loadHealthKnobs(
  db: pg.Pool,
  tenantId: string,
  channelSessionId: string,
  logger?: Logger,
): Promise<HealthKnobs> {
  const { rows } = await db.query<{ health_knobs: unknown }>(
    `select health_knobs from channel_knobs where organization_id = $1 and channel_session_id = $2`,
    [tenantId, channelSessionId],
  );
  const raw = rows[0]?.health_knobs;
  if (raw === null || raw === undefined) return { ...HEALTH_DEFAULTS };
  const parsed = parseHealthKnobs(raw);
  if (!parsed) {
    logger?.warn('health_knobs inválido em channel_knobs — usando defaults conservadores', {
      tenantId,
      channelSessionId,
    });
    return { ...HEALTH_DEFAULTS };
  }
  return parsed;
}

interface SessionRates {
  totalSends: number;
  blockedSends: number;
  sentLeads: number;
  respondedLeads: number;
}

/**
 * Computa block/response rate do número na janela — só de fontes já drenadas/medidas.
 * Atribuição send_ledger→número: `exists` em conversations (contact_id +
 * channel_session_id) — send_ledger não guarda a sessão; a conversa do contato
 * naquele número é o vínculo durável. **Inclui as conversas de GRUPO da mesma
 * sessão (#2729)**: com a chave do grupo ligada a IA envia por ali, e um envio
 * que o circuito não vê é um bloqueio que ele não pausa antes de acontecer —
 * a conta passa a ser do NÚMERO, que é quem queima. Inbound via evento
 * ai_agent.dispatch_requested no event_log do CRM (payload.channel_session_id/
 * contact_id — as chaves que lib/waha/ingest.ts e o ingest de grupo emitem).
 *
 * @internal exportada para o invariante `saude-do-numero-conta-o-grupo`: a régua
 * é o SQL, então o teste tem de rodá-lo contra um Postgres de verdade — um dublê
 * de `query` provaria só que a função sabe chamar um dublê.
 */
export async function computeSessionRates(
  db: pg.Pool,
  tenantId: string,
  channelSessionId: string,
  windowMs: number,
): Promise<SessionRates> {
  const { rows } = await db.query<{
    total_sends: number;
    blocked_sends: number;
    sent_leads: number;
    responded_leads: number;
  }>(
    `with cut as (select now() - ($3 * interval '1 millisecond') as t)
     select
       (select count(*) from send_ledger sl
          where sl.organization_id = $1 and sl.created_at >= (select t from cut)
            and exists (
              select 1 from conversations c
              where c.organization_id = $1 and c.contact_id = sl.contact_id
                and c.channel_session_id = $2::uuid))::int as total_sends,
       (select count(*) from send_ledger sl
          where sl.organization_id = $1 and sl.status = 'vetoed'
            and sl.created_at >= (select t from cut)
            and exists (
              select 1 from conversations c
              where c.organization_id = $1 and c.contact_id = sl.contact_id
                and c.channel_session_id = $2::uuid))::int as blocked_sends,
       (select count(distinct sl.contact_id) from send_ledger sl
          where sl.organization_id = $1 and sl.status = 'accepted'
            and sl.created_at >= (select t from cut)
            and exists (
              select 1 from conversations c
              where c.organization_id = $1 and c.contact_id = sl.contact_id
                and c.channel_session_id = $2::uuid))::int as sent_leads,
       (select count(distinct sl.contact_id) from send_ledger sl
          where sl.organization_id = $1 and sl.status = 'accepted'
            and sl.created_at >= (select t from cut)
            and exists (
              select 1 from conversations c
              where c.organization_id = $1 and c.contact_id = sl.contact_id
                and c.channel_session_id = $2::uuid)
            and exists (
              select 1 from event_log e
              where e.organization_id = $1 and e.event_type = 'ai_agent.dispatch_requested'
                and e.payload->>'channel_session_id' = $2::text
                and (e.payload->>'contact_id')::uuid = sl.contact_id
                and e.created_at >= (select t from cut)))::int as responded_leads`,
    [tenantId, channelSessionId, windowMs],
  );
  const r = rows[0];
  return {
    totalSends: r?.total_sends ?? 0,
    blockedSends: r?.blocked_sends ?? 0,
    sentLeads: r?.sent_leads ?? 0,
    respondedLeads: r?.responded_leads ?? 0,
  };
}

/** Percentual legível para o diagnóstico (fora de qualquer linha com literal de saúde). */
function pct(fraction: number): string {
  return `${(fraction * 100).toFixed(0)}%`;
}

/**
 * O item que a trava de número novo abre na Central. É o ÚNICO sinal na tela de
 * que os retornos automáticos do número pararam, e por isso nasce `warn`, não
 * `info` (doc 109): no nível informação ele era o mais fácil de ignorar, e o
 * texto antigo não dizia que nada saía. Traduzido pelo idioma da organização
 * (título e corpo saem do banco como foram gravados, nunca por `t()` na tela).
 */
export const TITULO_DO_GO_LIVE = 'Número novo aguardando liberação (go-live)';
// Uma linha só, sem `+`: a catraca do espanhol só resolve const de topo literal.
export const CORPO_DO_GO_LIVE =
  'Os retornos automáticos deste número estão parados até você liberar. Eles esperam na fila, nada é perdido, e voltam espaçados ao longo das horas seguintes. Responder quem te escreveu continua funcionando normalmente. Marque este item como resolvido quando o número estiver pronto para disparar.';

// A mesma trava numa conexão de REDE SOCIAL (A3, parte 2): não é "número" nem tem telefone, e
// "Número novo" na Central de quem conectou o Instagram dizia o contrário do que está acontecendo.
// Duas consts de topo, uma linha cada, pelo mesmo motivo das de cima.
export const TITULO_DO_GO_LIVE_DA_REDE = 'Conexão nova do {rede} aguardando liberação (go-live)';
export const CORPO_DO_GO_LIVE_DA_REDE =
  'Os retornos automáticos desta conexão do {rede} estão parados até você liberar. Eles esperam na fila, nada é perdido, e voltam espaçados ao longo das horas seguintes. Responder quem te escreveu continua funcionando normalmente. Marque este item como resolvido quando a conexão estiver pronta para disparar.';

/**
 * O texto do item de número novo. `rede` é a plataforma da sessão quando ela é uma conexão de
 * rede social (`metadata.social_platform`); com ela, o nome da rede vem do catálogo
 * (`SOCIAL_NETWORKS`) e o texto fala de CONEXÃO. Sem rede, ou com uma que o catálogo não conhece,
 * é o texto de sempre: o número de WhatsApp não muda nem uma vírgula.
 */
export function textoDoGoLive(idioma: Idioma, rede?: string | null): { title: string; body: string } {
  const conhecida = rede ? redeSocial(rede) : undefined;
  if (conhecida) {
    return {
      title: preencher(traduzir(TITULO_DO_GO_LIVE_DA_REDE, idioma), { rede: conhecida.label }),
      body: preencher(traduzir(CORPO_DO_GO_LIVE_DA_REDE, idioma), { rede: conhecida.label }),
    };
  }
  return { title: traduzir(TITULO_DO_GO_LIVE, idioma), body: traduzir(CORPO_DO_GO_LIVE, idioma) };
}

/**
 * A plataforma da sessão (`metadata.social_platform`), ou `null` para quem não é rede social
 * (o número de WhatsApp, sem a chave) e para a sessão que não existe.
 * Roda no client e na transação do tick: um erro aqui aborta a transação (Postgres 25P02),
 * então capturá-lo não deixaria o item ser gravado. Ele propaga como o de `idiomaDaOrg`; o
 * tick é desfeito e o seguinte tenta de novo.
 */
export async function redeDaSessaoDoGoLive(
  db: Pick<pg.PoolClient, 'query'>,
  organizationId: string,
  channelSessionId: string,
): Promise<string | null> {
  const { rows } = await db.query<{ rede: string | null }>(
    `select metadata->>'social_platform' as rede
       from channel_sessions where organization_id = $1 and id = $2`,
    [organizationId, channelSessionId],
  );
  return rows[0]?.rede ?? null;
}

/**
 * Texto do diagnóstico do inbox_item de saúde degradada, no idioma da
 * organização (a Central mostra o texto como foi gravado; `pt-BR` é o de
 * antes). SÓ taxas/contagens — PII jamais.
 */
function diagnosisBody(
  reason: Exclude<HoldReason, 'go_live'>,
  rates: SessionRates,
  k: HealthKnobs,
  idioma: Idioma = 'pt-BR',
): string {
  if (reason === 'block_rate') {
    const rate = rates.totalSends > 0 ? rates.blockedSends / rates.totalSends : 0;
    return preencher(
      traduzir(
        'Bloqueios em {taxa} dos {envios} últimos envios do número (limiar {limiar}). Outbound em espera automática — a fila retém, nada é perdido. Verifique o número (possível queima do WhatsApp) e resolva este item para retomar.',
        idioma,
      ),
      { taxa: pct(rate), envios: rates.totalSends, limiar: pct(k.blockRateThreshold) },
    );
  }
  const rate = rates.sentLeads > 0 ? rates.respondedLeads / rates.sentLeads : 0;
  return preencher(
    traduzir(
      'Taxa de resposta em {taxa} ({responderam} de {contatados} leads contatados responderam; piso {piso}). Outbound em espera automática — a fila retém. Verifique a abordagem/o número e resolva este item para retomar.',
      idioma,
    ),
    { taxa: pct(rate), responderam: rates.respondedLeads, contatados: rates.sentLeads, piso: pct(k.responseRateFloor) },
  );
}

export interface HealthTickResult {
  /** sessões avaliadas neste tick */
  evaluated: number;
  /** sessões que ENTRARAM em health-hold neste tick */
  held: number;
  /** sessões que SAÍRAM de health-hold neste tick (manual ou cool-down) */
  released: number;
  /** agent_inbox_items(number_health) inseridos (dedup por episódio) */
  alerts: number;
  /** jobs de envio retidos pelo enforce deste tick (F2-14, reason-aware) */
  jobsHeld: number;
  /** jobs de envio liberados pelo enforce deste tick */
  jobsReleased: number;
}

interface HealthRow {
  health_hold_active: boolean;
  health_released_at: Date | null;
  cooldown_elapsed: boolean;
  has_open_item: boolean;
}

/**
 * Decide e aplica a transição de UMA sessão sob lock (FOR UPDATE) — dois ticks
 * concorrentes serializam na row do espelho, então nunca duplicam item nem hold.
 * Devolve o delta {held, released, alerts} desta sessão.
 */
async function evaluateSession(
  harness: pg.Pool,
  tenantId: string,
  channelSessionId: string,
  rates: SessionRates,
  k: HealthKnobs,
): Promise<{ held: number; released: number; alerts: number }> {
  const delta = { held: 0, released: 0, alerts: 0 };
  const client = await harness.connect();
  // #2624 — mesma marcação do #2621: o finally só libera COM erro quem falhou
  // dentro da transação (release(err) → _remove no pg-pool, cliente descartado).
  let erroNaTransacao: Error | undefined;
  try {
    await client.query('begin');
    // #6373 — o LOCK e a LEITURA têm de ser comandos separados. Num comando só
    // (`for update` + subconsulta `exists`), o tick B que esperou a trava de A
    // relê a LINHA na versão nova (EvalPlanQual), mas a subconsulta fica na foto
    // do começo do comando: B vê o hold que A escreveu e NÃO vê o item que A
    // inseriu — e cai no ramo errado: solta o go-live (`health_released_at`
    // volta a nulo nunca mais — efeito permanente) ou desliga o hold de
    // degradação que A acabou de ligar, com o aviso ainda aberto. Com o lock num
    // comando e a leitura no seguinte, a leitura de B abre DEPOIS do commit de
    // A e enxerga o item (READ COMMITTED tira foto nova a cada comando).
    const lock = await client.query(
      `select 1 from channel_session_health
        where organization_id = $1 and channel_session_id = $2
        for update`,
      [tenantId, channelSessionId],
    );
    if ((lock.rowCount ?? 0) === 0) {
      // sessão sumiu entre o list e o lock — nada a fazer
      await client.query('rollback');
      return delta;
    }
    const { rows } = await client.query<HealthRow>(
      `select
         h.health_hold_active,
         h.health_released_at,
         (h.health_held_at is not null and now() - h.health_held_at >= ($3 * interval '1 millisecond'))
           as cooldown_elapsed,
         exists (
           select 1 from agent_inbox_items i
           where i.organization_id = h.organization_id and i.ref_kind = $4 and i.ref_id = h.channel_session_id
             and i.status = 'open'
         ) as has_open_item
       from channel_session_health h
       where h.organization_id = $1 and h.channel_session_id = $2`,
      [tenantId, channelSessionId, k.cooldownMs, HEALTH_HOLD_REF_KIND],
    );
    const row = rows[0];
    if (row === undefined) {
      // sessão sumiu entre o lock e a leitura — nada a fazer
      await client.query('rollback');
      return delta;
    }

    const blockUnhealthy =
      rates.totalSends >= k.blockRateMinSends &&
      rates.totalSends > 0 &&
      rates.blockedSends / rates.totalSends >= k.blockRateThreshold;
    const responseUnhealthy =
      k.responseRateFloor > 0 &&
      rates.sentLeads >= k.responseRateMinSends &&
      rates.respondedLeads / rates.sentLeads < k.responseRateFloor;
    const unhealthy = blockUnhealthy || responseUnhealthy;
    const degradeReason: HoldReason = blockUnhealthy ? 'block_rate' : 'response_rate';

    const idiomaDaOrg = async (): Promise<Idioma> => {
      const org = await client.query<{ locale: string | null }>(
        'select locale from organizations where id = $1',
        [tenantId],
      );
      return normalizarIdioma(org.rows[0]?.locale ?? null);
    };

    const engageHold = async (reason: HoldReason): Promise<void> => {
      await client.query(
        `update channel_session_health
         set health_hold_active = true, health_hold_reason = $3, health_held_at = now(), updated_at = now()
         where organization_id = $1 and channel_session_id = $2`,
        [tenantId, channelSessionId, reason],
      );
      delta.held = 1;
      const idioma = await idiomaDaOrg();
      const item =
        reason === 'go_live'
          ? textoDoGoLive(idioma, await redeDaSessaoDoGoLive(client, tenantId, channelSessionId))
          : {
              title: traduzir('Saúde do número degradada — outbound em espera automática', idioma),
              body: diagnosisBody(reason, rates, k, idioma),
            };
      // inbox item 1× por episódio: só cria se não há item aberto do número (dedup).
      const ins = await client.query(
        `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
         select $1, 'other', $2, $3, $4, $5, $6
         where not exists (
           select 1 from agent_inbox_items
           where organization_id = $1 and ref_kind = $5 and ref_id = $6 and status = 'open'
         )`,
        [
          tenantId,
          'warn',
          item.title,
          item.body,
          HEALTH_HOLD_REF_KIND,
          channelSessionId,
        ],
      );
      delta.alerts = ins.rowCount ?? 0;
    };

    const clearHold = async (): Promise<void> => {
      await client.query(
        `update channel_session_health
         set health_hold_active = false, health_hold_reason = null, updated_at = now()
         where organization_id = $1 and channel_session_id = $2`,
        [tenantId, channelSessionId],
      );
      delta.released = 1;
    };

    if (row.health_released_at === null) {
      // Número novo (fail-safe): nasce em hold com razão go_live; libera SÓ por ato
      // explícito (humano resolve o item = liberação inicial de go-live).
      if (!row.health_hold_active) {
        await engageHold('go_live');
      } else if (!row.has_open_item) {
        await client.query(
          `update channel_session_health
           set health_released_at = now(), health_hold_active = false, health_hold_reason = null, updated_at = now()
           where organization_id = $1 and channel_session_id = $2`,
          [tenantId, channelSessionId],
        );
        delta.released = 1;
      } else {
        // Item aberto antes de o aviso subir para `warn`: reescrito UMA vez com o
        // texto de hoje — quem atualiza com número ainda em aquecimento precisa
        // ver que os retornos pararam. Depois disso o filtro `severity = 'info'`
        // não casa mais nada.
        const item = textoDoGoLive(
          await idiomaDaOrg(),
          await redeDaSessaoDoGoLive(client, tenantId, channelSessionId),
        );
        await client.query(
          `update agent_inbox_items set severity = 'warn', title = $3, body = $4
           where organization_id = $1 and ref_kind = $5 and ref_id = $2 and status = 'open' and severity = 'info'`,
          [tenantId, channelSessionId, item.title, item.body, HEALTH_HOLD_REF_KIND],
        );
      }
    } else if (row.health_hold_active) {
      // Já liberado alguma vez → circuito de degradação. Retomada:
      if (!row.has_open_item) {
        // manual: humano resolveu o item.
        await clearHold();
      } else if (row.cooldown_elapsed && !unhealthy) {
        // automática: cool-down decorrido E recuperado → libera e auto-resolve o episódio.
        await clearHold();
        await client.query(
          `update agent_inbox_items set status = 'resolved'
           where organization_id = $1 and ref_kind = $2 and ref_id = $3 and status = 'open'`,
          [tenantId, HEALTH_HOLD_REF_KIND, channelSessionId],
        );
      }
    } else if (unhealthy) {
      await engageHold(degradeReason);
    }

    await client.query('commit');
    return delta;
  } catch (err) {
    // #2624 — marcado ANTES do rollback: se o rollback estourar e virar
    // AggregateError, o cliente ainda sai COM erro e o pg-pool o descarta.
    erroNaTransacao = err instanceof Error ? err : new Error(String(err));
    try {
      await client.query('rollback');
    } catch (rollbackErr) {
      throw new AggregateError([err, rollbackErr], 'rollback falhou na avaliação de saúde do número');
    }
    throw err;
  } finally {
    client.release(erroNaTransacao);
  }
}

/**
 * Um tick do circuito: para cada número do espelho, computa taxas → decide hold/unhold
 * (sob lock) → enforce dos holds (reason-aware, uma vez no fim). Idempotente; um tick
 * perdido é recuperado no seguinte. Erro numa sessão não derruba as demais.
 * ponytail: laço por sessão (N minúsculo no MVP: 1 número piloto); se um tenant tiver
 * muitos números, o upgrade é uma agregação set-based — não antes de precisar.
 */
export async function channelHealthTick(harness: pg.Pool, log?: Logger): Promise<HealthTickResult> {
  const result: HealthTickResult = {
    evaluated: 0,
    held: 0,
    released: 0,
    alerts: 0,
    jobsHeld: 0,
    jobsReleased: 0,
  };
  const { rows: sessions } = await harness.query<{
    organization_id: string;
    channel_session_id: string;
  }>('select organization_id, channel_session_id from channel_session_health');
  for (const s of sessions) {
    try {
      const k = await loadHealthKnobs(harness, s.organization_id, s.channel_session_id, log);
      const rates = await computeSessionRates(
        harness,
        s.organization_id,
        s.channel_session_id,
        k.windowMs,
      );
      const delta = await evaluateSession(harness, s.organization_id, s.channel_session_id, rates, k);
      result.evaluated += 1;
      result.held += delta.held;
      result.released += delta.released;
      result.alerts += delta.alerts;
    } catch (err) {
      log?.error('health: avaliação de sessão falhou — segue as demais', {
        channel_session_id: s.channel_session_id,
        error: errMsg(err),
      });
    }
  }
  const jobs = await enforceHolds(harness);
  result.jobsHeld = jobs.held;
  result.jobsReleased = jobs.released;
  return result;
}

export interface HealthLoopConfig {
  /** ritmo do ticker — knob NUMBER_HEALTH_INTERVAL_MS */
  intervalMs: number;
}

/**
 * Loop de produção (main.ts) — roda contra o Postgres do harness (não precisa do CRM;
 * só lê o que já foi drenado/medido). Tick falhado loga e espera o próximo.
 */
export async function runHealthLoop(
  harness: pg.Pool,
  cfg: HealthLoopConfig,
  log: Logger,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const tick = await channelHealthTick(harness, log);
      const activity = tick.held + tick.released + tick.alerts + tick.jobsHeld + tick.jobsReleased;
      if (activity > 0) log.info('health: tick processado', { ...tick });
    } catch (err) {
      log.error('health: tick falhou — tenta no próximo intervalo', { error: errMsg(err) });
    }
    try {
      await sleep(cfg.intervalMs, undefined, { signal });
    } catch {
      break; // abort durante o sleep = shutdown
    }
  }
}
