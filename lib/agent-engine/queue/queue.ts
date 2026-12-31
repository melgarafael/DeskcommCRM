/**
 * Fila durável no Postgres do harness — FOR UPDATE SKIP LOCKED com lane por contact_id
 * (F2-03; stack.md §3, blueprint 8.6). Primitivas puras: enqueue, claim, complete,
 * fail e reaper. O worker-loop de produção chega na F2-04.
 *
 * Claim em DUAS etapas (stack.md §3 "Claim da fila"):
 *   a) dedup por lane DENTRO do lote via DISTINCT ON — sem isso, 2 jobs pending do
 *      MESMO lead no mesmo lote violariam a unique parcial e o 23505 abortaria o
 *      lote INTEIRO (starvation no hot path);
 *   b) FOR UPDATE SKIP LOCKED + UPDATE para 'running' (attempts incrementa AQUI).
 * O índice parcial uniq_job_queue_one_running_per_contact fica de CINTO: na corrida
 * residual entre workers o 23505 é capturado e o claim perde só a rodada.
 *
 * Sem imports de RUNTIME de propósito: o worker de teste do SIGKILL roda este
 * módulo direto no Node 22 (type stripping), que não resolve especificador .js→.ts.
 */
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

export type JobKind =
  | 'inbound_turn'
  | 'followup_turn'
  | 'watchdog'
  | 'flywheel'
  | 'case_reply_turn'
  | 'operator_turn'
  | 'transactional_delivery'
  | 'approved_reply'
  | 'history_analysis';
export type JobStatus = 'pending' | 'running' | 'done' | 'failed' | 'dead';

export interface JobRow {
  id: string;
  organization_id: string;
  contact_id: string | null;
  kind: JobKind;
  source_event_id: string | null;
  payload: Record<string, unknown>;
  /** Estado interno da apresentação; JSON externo/legado não é autoridade. */
  catalog_presentation_snapshot?: unknown;
  status: JobStatus;
  priority: number;
  run_after: Date;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  locked_by: string | null;
  locked_at: Date | null;
  /** Texto original da aquisição; Date do driver perde microssegundos. */
  claim_acquired_at?: string;
  created_at: Date;
}

/**
 * Superfície mínima comum a pg.Pool e pg.PoolClient — é o que permite enfileirar o
 * PRÓXIMO evento dentro da transação do complete (mesmo commit, blueprint 8.6).
 */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

// Serializa claimers (vizinho do lock do migrate, 727257): contar 'running' +
// reservar capacidade vira atômico — o cap global nunca é excedido por corrida.
const CLAIM_LOCK_KEY = 727258;

export interface EnqueueInput {
  kind: JobKind;
  leadId?: string | null;
  sourceEventId?: string | null;
  payload?: Record<string, unknown>;
  priority?: number;
  runAfter?: Date;
  maxAttempts?: number;
}

/**
 * Insere um job. `sourceEventId` deduplica evento→job (unique parcial + captura de
 * 23505): re-entrega at-least-once devolve a MESMA linha com `deduped: true`.
 */
export async function enqueueJob(
  db: Queryable,
  tenantId: string,
  input: EnqueueInput,
): Promise<{ job: JobRow; deduped: boolean }> {
  try {
    const { rows } = await db.query<JobRow>(
      `insert into job_queue
         (organization_id, contact_id, kind, source_event_id, payload, priority, run_after, max_attempts)
       values
         ($1, $2, $3, $4, $5,
          coalesce($6::smallint, 100),      -- espelham os defaults do DDL (0002)
          coalesce($7::timestamptz, now()),
          coalesce($8::smallint, 5))
       returning *`,
      [
        tenantId,
        input.leadId ?? null,
        input.kind,
        input.sourceEventId ?? null,
        input.payload ?? {},
        input.priority ?? null,
        input.runAfter ?? null,
        input.maxAttempts ?? null,
      ],
    );
    return { job: mustRow(rows, 'job_queue insert'), deduped: false };
  } catch (err) {
    if (!isUniqueViolation(err) || input.sourceEventId == null) {
      throw err;
    }
    const { rows } = await db.query<JobRow>(
      'select * from job_queue where organization_id = $1 and source_event_id = $2',
      [tenantId, input.sourceEventId],
    );
    return { job: mustRow(rows, 'job_queue dedup'), deduped: true };
  }
}

export interface ClaimOptions {
  workerId: string;
  /** Cap GLOBAL de jobs 'running' simultâneos — knob QUEUE_MAX_CONCURRENCY (env.ts), nunca constante. */
  maxConcurrency: number;
  /** Máximo de jobs por rodada de claim (default: o próprio maxConcurrency). */
  batchSize?: number;
}

/**
 * O mesmo canal que o handler usa: payload direto ou conversa do atendimento,
 * sempre da organização e do contato do job. Comparar o id como texto mantém
 * payload malformado fora do canal, sem derrubar a rodada com um cast de UUID.
 * Compartilhado com o watchdog para o claim não voltar a usar outra régua.
 */
export const CANAL_DO_JOB_SQL = `coalesce(
         j.payload->>'channel_session_id',
         (select c.channel_session_id::text from conversations c
           where c.organization_id = j.organization_id
             and c.contact_id = j.contact_id
             and c.id::text = j.payload #>> '{service_boundary,conversation_id}'))`;

/**
 * ─── A régua única do job RETIDO (issue #6128) ─────────────────────────────
 *
 * "Retido" é o job que o hold de canal tirou da fila SEM perdê-lo: o `run_after`
 * original vai para o payload em `held_run_after` e a linha passa a valer
 * `'infinity'` (`enforceHolds`, `session-watchdog.ts`, e a retenção do próprio
 * claim). Três consequências, e todas precisam da MESMA leitura:
 *
 *   - ele não é trabalho a fazer: o claim o recusa, a rajada não pega carona
 *     nele e a janela de resposta não o acorda;
 *   - ele não é trabalho VENCIDO: para o relógio vale `'infinity'`, nunca o
 *     `run_after` que estiver na coluna (ver `SQL_FALTA_PARA_O_PROXIMO_JOB`);
 *   - quando o canal volta, a liberação devolve o horário guardado e apaga a
 *     marca — aí ele volta a ser elegível, UMA vez.
 *
 * A régua mora AQUI, e não copiada em cada consulta, porque a assimetria já
 * custou caro: a busca da rajada excluía o retido e o UPDATE que estende a
 * janela não, então a retenção que caísse entre os dois devolvia à coluna um
 * horário FINITO num job ainda retido. O relógio o contava como vencido (0 ms) e
 * o worker girava a fila a cada `QUEUE_CLAIM_RETRY_INTERVAL_MS` (250 ms) até o
 * canal voltar, com o claim recusando o job a cada volta.
 *
 * `alias` é o nome da tabela na consulta (`''` quando o statement não usa
 * alias, `'j'` quando usa). Comparar por TEXTO, sem cast de uuid, é o mesmo
 * critério das outras consultas do drenador: payload sem a chave não casa.
 *
 * Sem import de RUNTIME novo neste módulo de propósito — ver o cabeçalho: o
 * worker de teste do SIGKILL roda este arquivo direto no Node (type stripping),
 * que não resolve especificador `.js`→`.ts`. Por isso a régua nasce aqui e os
 * vizinhos a importam daqui, e não o contrário.
 */
export const MARCADOR_DE_RETENCAO = 'held_run_after';

/** Canal que prendeu o job — a liberação exige que seja o MESMO número. */
export const MARCADOR_DO_CANAL_RETIDO = 'held_channel_session_id';

/** O horário VIGENTE de um job retido: é o que a retenção grava na coluna. */
export const RUN_AFTER_DO_RETIDO = "'infinity'::timestamptz";

function coluna(alias: string, nome: string): string {
  return alias === '' ? nome : `${alias}.${nome}`;
}

/** Predicado SQL: a linha está RETIDA (o payload carrega o marcador). */
export function jobRetidoSql(alias = ''): string {
  return `(${coluna(alias, 'payload')} ? '${MARCADOR_DE_RETENCAO}')`;
}

/** O complemento, para as consultas que só trabalham com job livre. */
export function jobNaoRetidoSql(alias = ''): string {
  return `not ${jobRetidoSql(alias)}`;
}

/**
 * O watchdog retém em lotes; o claim precisa respeitar a trava também entre
 * dois ticks. Go-live segura só o retorno que o negócio inicia. Canal fora do
 * ar e os demais holds de saúde seguram tanto retorno quanto resposta.
 * O claim retém o job, além de recusá-lo: a liberação precisa encontrar as
 * marcas mesmo quando o humano resolve o aviso antes do próximo watchdog.
 */
const JOB_SEM_HOLD_DE_CANAL_SQL = `(j.kind not in ('inbound_turn', 'followup_turn')
      or not exists (
        select 1 from channel_sessions s
        left join channel_session_health h
          on h.organization_id = s.organization_id and h.channel_session_id = s.id
        where s.organization_id = j.organization_id
          and s.id::text = ${CANAL_DO_JOB_SQL}
          and (s.status <> 'WORKING'
               or (coalesce(h.health_hold_active, false)
                   and (h.health_hold_reason is distinct from 'go_live' or j.kind = 'followup_turn')))
      ))`;

const CLAIM_SQL = `
  -- Reter também respeita o contrato não-bloqueante do claim: uma linha
  -- travada por outra conexão não segura o job saudável de outra lane. Usa
  -- o mesmo tamanho de lote já calculado, sem varrer/escrever toda a fila.
  with para_reter as materialized (
    select j.id, ${CANAL_DO_JOB_SQL} as canal
    from job_queue j
    where j.status = 'pending'
      and ${jobNaoRetidoSql('j')}
      and not ${JOB_SEM_HOLD_DE_CANAL_SQL}
    order by j.priority, j.run_after, j.id
    limit $1
    for update of j skip locked
  ),
  retidos as (
    update job_queue j
    set payload = jsonb_set(j.payload, '{${MARCADOR_DE_RETENCAO}}', to_jsonb(j.run_after))
                  || jsonb_build_object('${MARCADOR_DO_CANAL_RETIDO}', r.canal),
        run_after = ${RUN_AFTER_DO_RETIDO}
    from para_reter r
    where j.id = r.id
    returning j.id
  ),
  dedup as (
    -- etapa (a): no máximo 1 job por lane por lote; lane sem lead = o próprio id
    select distinct on (coalesce(j.contact_id, j.id)) j.id
    from job_queue j
    where j.status = 'pending' and j.run_after <= now()
      -- CTEs compartilham a foto anterior ao UPDATE. O RETURNING torna os
      -- conjuntos disjuntos sem depender de enxergar run_after já alterado.
      and not exists (select 1 from retidos where retidos.id = j.id)
      and ${JOB_SEM_HOLD_DE_CANAL_SQL}
      and (j.contact_id is null
           or not exists (select 1 from job_queue r
                          where r.contact_id = j.contact_id and r.status = 'running'))
    order by coalesce(j.contact_id, j.id), j.priority, j.run_after
  ),
  runnable as (
    -- etapa (b): lock sem bloquear ninguém
    select j.id from job_queue j
    join dedup d on d.id = j.id
    where j.status = 'pending'
    order by j.priority, j.run_after
    limit $1
    for update of j skip locked
  )
  update job_queue
  set status = 'running', locked_by = $2, locked_at = now(), attempts = attempts + 1,
      -- A marca de renovação é do lease ANTERIOR (#5926): sem apagá-la no claim,
      -- a próxima execução herdaria a batida da que morreu e o reaper nunca mais
      -- devolveria este job. O operador - do jsonb preserva o resto do payload.
      payload = job_queue.payload - 'lease_renovado_em'
  where id in (select id from runnable)
  returning *, locked_at::text as claim_acquired_at`;

/**
 * Claima até `batchSize` jobs respeitando o cap global (`maxConcurrency`): a soma de
 * jobs 'running' no banco nunca passa do cap. O advisory xact lock serializa só o
 * claim (milissegundos), nunca o processamento — e por contar no banco vale até para
 * N processos no MESMO Postgres (o worker de teste do SIGKILL usa isso).
 * ponytail: cap é do daemon único; se um dia houver N daemons em bancos separados,
 * vira knob agregado por daemon.
 */
/**
 * Quantos MILISSEGUNDOS faltam até o próximo job ficar claimável — `null` quando
 * não há nenhum `pending`. É o relógio que o loop consulta ANTES de abrir o claim.
 * Inclui job sob hold ainda sem marca: acorda UMA vez para o claim retê-lo.
 * Depois, `run_after = 'infinity'` faz o relógio dormir, sem girar em falso.
 *
 * Um `select` só, sem `connect`, sem `begin` e sem advisory lock: o claim custa 5
 * statements e 638 B de egress por rodada (medido no protocolo, fila vazia), e
 * numa instalação ociosa ele rodava 4×/s para sempre — a issue #258. Este aqui
 * custa 1 statement e 54 B, e é servido por `idx_job_queue_claim` (o parcial de
 * `status='pending'` que já existe). Medido com EXPLAIN (ANALYZE, BUFFERS) no
 * Postgres do `pnpm test:db` (pg15), 50 mil pendentes (2 mil retidos, um deles
 * com horário finito) + 5 mil `done`: Index Scan no índice, 8 buffers, 0,03 ms
 * — o patamar da consulta antiga (Index Only Scan, 3 buffers, 0,02 ms). Só a
 * fila SEM nenhum job livre lê os retidos um a um (2 mil retidos: 98 buffers,
 * 0,4 ms), e aí o worker não tem mesmo o que fazer.
 *
 * O `min()` agrega a COLUNA, nunca uma expressão: é o que deixa o Postgres
 * trocar o agregado por "o primeiro do índice". A primeira versão do #6200
 * agregava `min(case when retido then 'infinity' else run_after end)`, e com
 * os mesmos 50 mil pendentes o plano virou Seq Scan: 800 buffers, 8 ms, a cada
 * rodada ociosa. Guardado em tests/invariants/queue-relogio.test.ts.
 *
 * A garantia não é "o claim nunca perde um job por causa desta leitura". Ela é
 * MAIS FRACA e é a verdadeira: como a leitura é uma FOTO (o `now()` dela é o
 * instante da própria transação), um job que vence entre a foto e o despertar
 * fica esperando — mas só até a próxima foto, porque nada no produto tira uma
 * linha de `pending`+vencida. Ou seja: **a foto nunca esconde um job por mais de
 * um `QUEUE_POLL_INTERVAL_MS`**. Medido: 1.300 estados de fronteira em fuzz
 * diferencial contra o `claimJobs` real, zero casos de job escondido.
 *
 * Quatro armadilhas, todas com caso em tests/invariants/queue-relogio.test.ts:
 *   - o `case when` é OBRIGATÓRIO: `greatest(NULL, 0)` no Postgres devolve 0, não
 *     NULL — sem ele a fila VAZIA se disfarçaria de "job vencido" e o loop
 *     voltaria a girar no ritmo curto, que é exatamente o defeito da issue;
 *   - o clamp segura `run_after = 'infinity'`, que o hold do session-watchdog
 *     grava (`session-watchdog.ts`), e que estouraria o `int4` do cast. Ele
 *     clampa o TIMESTAMP, e não o resultado, e a ordem NÃO é estilo: em
 *     Postgres 15 e 16 `'infinity'::timestamptz - now()` é um ERRO do servidor
 *     (`cannot subtract infinite timestamps`), então um `least()` aplicado ao
 *     resultado nunca chega a rodar. Medido nos dois: pg15 devolve o erro,
 *     pg17 devolve `infinity`. Enquanto o piso declarado era pg17 isto era
 *     latente; num Postgres 15 quebra o RELÓGIO do worker
 *     (`workers/agent-worker/main.ts`), que é quem chama esta função.
 *     Guardado por `tests/unit/aritmetica-de-timestamp-infinito.test.ts`;
 *   - o `::int` faz o pg devolver `number`; sem ele viria `string` de `numeric`;
 *   - o job RETIDO fica fora do `min()` (#6128): ele vale `'infinity'` mesmo que
 *     uma escrita antiga tenha deixado horário finito na coluna. Sem isso, o
 *     retido vira "0 ms" — o claim recusa, o worker volta em 250 ms, e a fila
 *     gira até o canal voltar. Quando SÓ há retidos, o relógio responde o teto
 *     de 1 dia, e não `null`: `null` é "fila vazia" e põe o laço no recuo de
 *     até `QUEUE_IDLE_MAX_INTERVAL_MS`, e a liberação (`enforceHolds`) não
 *     acorda a soneca — o job liberado esperaria até esse teto para sair.
 */
export const SQL_FALTA_PARA_O_PROXIMO_JOB = `select case
            when falta is null then null
            -- O clamp é do TIMESTAMP, não do resultado — e a ordem é o
            -- conserto. Ver o parágrafo do 'infinity' no cabeçalho: em
            -- Postgres 15 a SUBTRAÇÃO estoura antes de qualquer least()
            -- ('cannot subtract infinite timestamps'), então clampar depois
            -- protege só quem já está no 17.
            else greatest(
                   extract(epoch from (
                     least(falta, now() + interval '1 day') - now()
                   )) * 1000,
                   0
                 )::int
          end as falta_ms
     from (select coalesce(
                    (select min(run_after)
                       from job_queue
                      where status = 'pending'
                        and ${jobNaoRetidoSql()}),
                    -- Sem job livre, o que sobra pendente é retido: vale o teto.
                    case when (select min(run_after) from job_queue where status = 'pending') is not null
                         then ${RUN_AFTER_DO_RETIDO} end
                  ) as falta) relogio`;

export async function faltaParaOProximoJob(pool: Pool): Promise<number | null> {
  const { rows } = await pool.query<{ falta_ms: number | null }>(
    SQL_FALTA_PARA_O_PROXIMO_JOB,
  );
  return rows[0]?.falta_ms ?? null;
}

export async function claimJobs(pool: Pool, opts: ClaimOptions): Promise<JobRow[]> {
  const client = await pool.connect();
  // #2506: consulta que estoura o query_timeout rejeita a promessa mas NÃO destrói
  // o socket (pg 8.23, fora do modo pipeline). Liberado com release() sem erro, este
  // cliente volta ao pool com a transação antiga aberta e é reemprestado nela — o
  // próximo dono roda dentro da transação do anterior. O finally lê daqui.
  let erroNaTransacao: Error | undefined;
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [CLAIM_LOCK_KEY]);
    const running = await client.query<{ n: number }>(
      `select count(*)::int as n from job_queue where status = 'running'`,
    );
    const free = Math.min(
      opts.batchSize ?? opts.maxConcurrency,
      opts.maxConcurrency - (running.rows[0]?.n ?? 0),
    );
    if (free <= 0) {
      await client.query('rollback');
      return [];
    }
    const { rows } = await client.query<JobRow>(CLAIM_SQL, [free, opts.workerId]);
    await client.query('commit');
    return rows;
  } catch (err) {
    erroNaTransacao = err instanceof Error ? err : new Error(String(err));
    await rollback(client, err);
    if (isUniqueViolation(err)) {
      return []; // cinto do índice parcial: corrida residual perde só a rodada
    }
    throw err;
  } finally {
    client.release(erroNaTransacao);
  }
}

/**
 * Renova o lease de um job 'running' SEM mexer em `locked_at` (#5926).
 *
 * O lease é `QUEUE_VISIBILITY_TIMEOUT_MS` (600 s por default, `env.ts:88`) e o
 * turno de resposta pode passar disso — modelo lento, fila de mídia, laço de
 * ferramentas. Sem renovação, o reaper devolve o job no meio do turno e um segundo
 * worker o pega com o primeiro ainda rodando: o cliente recebe a bolha 1 da
 * primeira execução e a bolha 2 da segunda (`send_ledger` só barra a MESMA bolha,
 * `unique (job_id, seq)`; a reexecução recomeça o `seq` do zero).
 *
 * ─── Por que a batida NÃO é um `locked_at = now()` ────────────────────────────
 *
 * `locked_at` é a MARCA DA AQUISIÇÃO: `claim_acquired_at` nasce dele no claim e é
 * comparado por igualdade em `completeJob`, `failJob`, `cancelJob`,
 * `rescheduleJob` e na cerca do turno autônomo (`fronteira-server.ts:103`). Mexer
 * nele a cada batida invalidaria o lease que o próprio worker está usando — o
 * turno morreria em `StaleServiceBoundaryError` na hora de enviar. Então a
 * renovação vai no `payload`, que já carrega marcadores deste tipo
 * (`held_run_after`), e só o reaper a lê como âncora de idade.
 *
 * Devolve `false` quando a linha não é mais deste worker (lease perdido): quem
 * chama para de renovar e o turno segue para a cerca de envio, que é quem recusa
 * o efeito de uma execução que já não é dona do job.
 */
export async function renovarLease(
  db: Queryable,
  job: { jobId: string; workerId: string },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `update job_queue
        set payload = coalesce(payload, '{}'::jsonb)
                      || jsonb_build_object('lease_renovado_em', now())
      where id = $1 and status = 'running' and locked_by = $2`,
    [job.jobId, job.workerId],
  );
  return (rowCount ?? 0) === 1;
}

/**
 * Conclui o job DENTRO de uma transação e expõe o client dela: escrita de estado e
 * emissão do próximo evento acontecem no MESMO commit do complete (blueprint 8.6).
 * Se o lease foi perdido (reaper devolveu o job após visibility timeout e outro
 * worker o re-claimou), NADA é commitado — exactly-once de efeito.
 */
export async function completeJob<T = void>(
  pool: Pool,
  jobId: string,
  workerId: string,
  inSameCommit?: (tx: PoolClient) => Promise<T>,
  acquiredAt?: string,
): Promise<T> {
  const client = await pool.connect();
  // #2506 — mesma marcação do claimJobs: o finally só libera COM erro quem falhou
  // dentro da transação (senão o pg-pool o reempresta com o BEGIN antigo de pé).
  let erroNaTransacao: Error | undefined;
  try {
    await client.query('begin');
    const result = (inSameCommit ? await inSameCommit(client) : undefined) as T;
    const done = await client.query(
      `update job_queue set status = 'done', locked_by = null, locked_at = null
       where id = $1 and status = 'running' and locked_by = $2 and ($3::timestamptz is null or locked_at=$3)`,
      [jobId, workerId, acquiredAt ?? null],
    );
    if (done.rowCount !== 1) {
      throw new Error(
        `lease do job ${jobId} perdido no complete (re-claim pós visibility timeout?) — efeitos descartados`,
      );
    }
    await client.query('commit');
    return result;
  } catch (err) {
    erroNaTransacao = err instanceof Error ? err : new Error(String(err));
    await rollback(client, err);
    throw err;
  } finally {
    client.release(erroNaTransacao);
  }
}

/**
 * Devolve o job à fila após falha (attempts já foi incrementado no claim). Excedeu
 * `max_attempts` → 'dead' + escalação humana em agent_inbox_items (kind='job_dead'), no
 * MESMO statement (atômico). Devolve null se o lease já não era deste worker.
 *
 * Backoff exponencial no retry (10s, 20s, 40s, 80s, capado em 120s — chave em
 * `attempts`, já pós-incremento do claim): sem isso `run_after` fica intocado e
 * o job cai `pending` já vencido, então o próximo `claimJobs` (poll de poucos
 * segundos) o repega na hora. Contra um erro transitório de rate limit (TPM da
 * OpenAI, por ex.) isso queima as 5 tentativas em menos de 1s — o rate limit não
 * teve NENHUM tempo pra ceder entre uma tentativa e outra, e o job morre por um
 * incidente que um minuto de espera resolveria sozinho. Caso real desta VPS,
 * 2026-08-31: 49 jobs mortos em rajadas de poucos segundos, todos por TPM.
 */
export async function failJob(
  db: Queryable,
  jobId: string,
  workerId: string,
  error: unknown,
  acquiredAt?: string,
): Promise<JobRow | null> {
  const { rows } = await db.query<JobRow>(
    `with updated as (
       update job_queue
       set status = case when attempts >= max_attempts then 'dead' else 'pending' end,
           run_after = case
             when attempts >= max_attempts then run_after
             else now() + (least(power(2, greatest(attempts - 1, 0)) * 10, 120) * interval '1 second')
           end,
           locked_by = null, locked_at = null, last_error = $3
       where id = $1 and status = 'running' and locked_by = $2 and ($4::timestamptz is null or locked_at=$4)
       returning *
     ),
     alert as (
       insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
       select organization_id, 'job_dead', 'critical',
              'Job descartado após esgotar tentativas',
              -- O erro que matou o job vai JUNTO. Antes o corpo era só
              -- 'kind=...; attempts=5' e jogava fora a única informação que
              -- resolveria: o aviso existia, e não dizia nada. Caso real desta
              -- VPS: 16 alertas críticos idênticos enquanto o erro guardado em
              -- last_error dizia exatamente o que configurar.
              'kind=' || kind || '; attempts=' || attempts
                || coalesce(chr(10) || 'Motivo: ' || left(last_error, 400), ''),
              'job_queue', id
       from updated
       where status = 'dead'
     )
     select * from updated`,
    [jobId, workerId, normalizeError(error), acquiredAt ?? null],
  );
  return rows[0] ?? null;
}

/**
 * Cancela o job em definitivo (status 'failed', terminal) — veto PERMANENTE de
 * negócio (ex.: 403 is_blocked no sink, F2-06): não é incidente de sistema, então
 * nem retry nem 'dead' + alerta crítico (seria ruído de inbox para um opt-out).
 * A razão fica em last_error (normalizada — nunca conteúdo de mensagem).
 * Devolve null se o lease já não era deste worker.
 */
export async function cancelJob(
  db: Queryable,
  jobId: string,
  workerId: string,
  reason: string,
  acquiredAt?: string,
): Promise<JobRow | null> {
  const { rows } = await db.query<JobRow>(
    `update job_queue
     set status = 'failed', locked_by = null, locked_at = null, last_error = $3
     where id = $1 and status = 'running' and locked_by = $2 and ($4::timestamptz is null or locked_at=$4)
     returning *`,
    [jobId, workerId, normalizeError(reason), acquiredAt ?? null],
  );
  return rows[0] ?? null;
}

/**
 * Devolve o job a 'pending' com run_after adiado SEM consumir attempts (desfaz o
 * incremento do claim): espera de SESSÃO (resposta 'queued' do CRM, F2-06) não é
 * falha do job — sessão fora por horas não pode matar mensagem de lead saudável.
 * Devolve null se o lease já não era deste worker.
 */
export async function rescheduleJob(
  db: Queryable,
  jobId: string,
  workerId: string,
  opts: {
    delayMs: number;
    reason: string;
    acquiredAt?: string;
    /**
     * Chaves a gravar no `payload` do MESMO job no MESMO update (#3383).
     *
     * O adiamento pela janela de resposta deixa o rastro `adiado_por_janela`
     * aqui — é ele que o drain lê para recusar a carona da rajada num job que
     * já não deveria estar dormindo, e que o `PUT /api/v1/ai/pacing` usa para
     * acordar quem está na fila. Junto do reagendamento de propósito: são duas
     * faces do MESMO fato, e em statements separados existiria um intervalo em
     * que o job já está adiado e ainda sem rastro (ou ao contrário).
     *
     * `||` do jsonb não pisa em chave alheia do payload (`held_run_after` do
     * session-watchdog, `ultima_inbound_vista` do anti-resposta-dupla).
     */
    payloadPatch?: Record<string, unknown>;
  },
): Promise<JobRow | null> {
  const { rows } = await db.query<JobRow>(
    `update job_queue
     set status = 'pending', locked_by = null, locked_at = null,
         run_after = now() + ($3 * interval '1 millisecond'),
         attempts = greatest(attempts - 1, 0),
         last_error = $4,
         payload = coalesce(payload, '{}'::jsonb) || coalesce($6::jsonb, '{}'::jsonb)
     where id = $1 and status = 'running' and locked_by = $2 and ($5::timestamptz is null or locked_at=$5)
     returning *`,
    [
      jobId,
      workerId,
      opts.delayMs,
      normalizeError(opts.reason),
      opts.acquiredAt ?? null,
      opts.payloadPatch === undefined ? null : JSON.stringify(opts.payloadPatch),
    ],
  );
  return rows[0] ?? null;
}

/**
 * Reaper do visibility timeout: job 'running' cujo lease venceu é de um worker
 * morto — volta a 'pending' (re-claim) ou, se já esgotou max_attempts, vira 'dead'
 * + agent_inbox_items. Timeout é knob (QUEUE_VISIBILITY_TIMEOUT_MS, env.ts).
 *
 * ─── A idade do lease conta a BATIDA, não só o `locked_at` (#5926) ────────────
 *
 * O turno de resposta pode passar do lease. `renovarLease` grava
 * `payload.lease_renovado_em` enquanto o worker está VIVO (e o claim apaga a
 * marca), então a idade que importa é a maior das duas: `locked_at` — que
 * continua sendo a marca da aquisição, comparada por igualdade no
 * `completeJob`/`failJob`/cerca do turno — e a última batida. Sem o `greatest`,
 * um turno de 12 minutos perdia o lease aos 10 e era reexecutado com o primeiro
 * ainda mandando bolhas.
 *
 * ─── O turno que JÁ falou não volta para a fila ──────────────────────────────
 *
 * Devolver o lease de um `inbound_turn` que já entregou bolha (`send_ledger`
 * `accepted`) entrega o MESMO job a uma segunda execução, que recomeça o `seq` do
 * zero: a bolha 1 vira `already_sent` e a 2 sai — o cliente recebe a resposta de
 * duas execuções. A régua de "já respondido" não cobre isto de propósito (ignora
 * as linhas do próprio job, `turno-ja-respondido.ts:145`), então quem fecha a
 * porta é o reaper: esse job vira `done` em vez de `pending`.
 *
 * Só `accepted` conta — `queued` NÃO. `queued` é "aceito e RETIDO" (sessão fora
 * de WORKING): nada saiu. No `inbound_turn`, o envio `queued` volta ao modelo
 * como `aceita_aguardando_canal` (`inbound-turn.ts`, ferramenta `send_message`)
 * e o turno termina `done` sem reagendar — `applySendOutcome` só é chamado ali
 * para `blocked`. A linha retida fica com o `redriveQueued` do
 * `session-reconciler` (que não alcança todo transporte) ou com o aviso de
 * `recover-stuck-messages`. Por isso um turno que CAIU tendo só `queued` volta a
 * `pending`, como antes desta mudança: a reexecução é a segunda chance de quem o
 * `redriveQueued` não alcança. Medição do @angelusbr no #5973 (10/12).
 *
 * A exceção é a retomada da apresentação do catálogo (#5982). Ela roda dentro
 * deste mesmo `inbound_turn`, uma bolha por vez, e o plano congelado no job
 * (`catalog_presentation_snapshot`) continua válido depois de uma queda: o
 * replay reconcilia o prefixo já entregue e segue do item seguinte. Por isso o
 * ramo 'done' NÃO vale quando o plano ainda tem seq sem linha no `send_ledger` —
 * fechar ali matava as bolhas que faltavam. O progresso vem do que já está
 * gravado (snapshot + ledger), não de campo novo.
 */
export async function reapExpiredJobs(
  db: Queryable,
  opts: { visibilityTimeoutMs: number },
): Promise<{ revived: number; dead: number; concluidos: number }> {
  const { rows } = await db.query<{ id: string; status: JobStatus }>(
    `with expired as (
       update job_queue
       set status = case
         -- An accepted approved reply only needs local receipt recognition.
         -- Exhausting send attempts must not discard that existing receipt.
         when kind='approved_reply' and exists(
           select 1 from send_ledger l where l.organization_id=job_queue.organization_id
           and l.job_id=job_queue.id and l.seq=1 and l.status='accepted'
         ) then 'pending'
         -- #5926: o turno que já falou não é reexecutado — vira 'done'.
         -- Só 'accepted': 'queued' é retido, nada saiu (ver o JSDoc).
         --
         -- #5982: exceto a retomada do catálogo A MEIO CAMINHO. O plano
         -- congelado no próprio job diz quantas bolhas ele ocupa
         -- (plan.physical_message_count) e onde o turno começou a contar
         -- (sends_already_counted); o send_ledger diz o que já saiu. Faltando
         -- seq do plano, o job volta para a fila e o replay reconcilia o prefixo
         -- entregue (resumePersistedCatalogPresentation) — o cliente não recebe
         -- bolha repetida. Snapshot ausente ou ilegível cai no else false: vale a
         -- régua de cima, sem campo novo e sem derrubar o reaper (que roda no
         -- BOOT do worker).
         when kind='inbound_turn' and exists(
           select 1 from send_ledger l where l.organization_id=job_queue.organization_id
           and l.job_id=job_queue.id and l.status = 'accepted'
         ) and not coalesce(
           case
             when jsonb_typeof(catalog_presentation_snapshot->'plan'->'physical_message_count')='number'
              and jsonb_typeof(catalog_presentation_snapshot->'sends_already_counted')='number'
             then (
               select count(*) < (catalog_presentation_snapshot->'plan'->>'physical_message_count')::numeric
                 from send_ledger faltando
                where faltando.organization_id=job_queue.organization_id
                  and faltando.job_id=job_queue.id
                  and faltando.seq > (catalog_presentation_snapshot->>'sends_already_counted')::numeric
             )
             else false
           end,
           false
         ) then 'done'
         when attempts >= max_attempts then 'dead' else 'pending' end,
           locked_by = null, locked_at = null,
           last_error = coalesce(last_error, 'visibility timeout excedido (worker morto?)')
       where status = 'running'
         and greatest(
               locked_at,
               coalesce((payload->>'lease_renovado_em')::timestamptz, locked_at)
             ) < now() - ($1 * interval '1 millisecond')
       -- last_error PRECISA sair no returning: a CTE do alerta abaixo só
       -- enxerga as colunas devolvidas aqui, não as da tabela. Faltando ela, a
       -- query inteira morre com "column last_error does not exist" — e como
       -- este reap roda no BOOT do worker, o worker não subia.
       returning id, organization_id, kind, attempts, status, last_error
     ),
     alert as (
       insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
       select organization_id, 'job_dead', 'critical',
              'Job descartado após esgotar tentativas',
              -- O erro que matou o job vai JUNTO. Antes o corpo era só
              -- 'kind=...; attempts=5' e jogava fora a única informação que
              -- resolveria: o aviso existia, e não dizia nada. Caso real desta
              -- VPS: 16 alertas críticos idênticos enquanto o erro guardado em
              -- last_error dizia exatamente o que configurar.
              'kind=' || kind || '; attempts=' || attempts
                || coalesce(chr(10) || 'Motivo: ' || left(last_error, 400), ''),
              'job_queue', id
       from expired
       where status = 'dead'
     )
     select id, status from expired`,
    [opts.visibilityTimeoutMs],
  );
  return {
    revived: rows.filter((r) => r.status === 'pending').length,
    dead: rows.filter((r) => r.status === 'dead').length,
    concluidos: rows.filter((r) => r.status === 'done').length,
  };
}

/**
 * PII fora do banco de erro: last_error guarda SÓ a 1ª linha da mensagem, truncada —
 * nunca conteúdo de mensagem de lead (que erros de handler podem carregar no corpo).
 */
function normalizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.split('\n', 1)[0] ?? '').slice(0, 300);
}

function mustRow<T>(rows: T[], what: string): T {
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`esperava uma linha de ${what}, veio nenhuma`);
  }
  return row;
}

async function rollback(client: PoolClient, cause: unknown): Promise<void> {
  try {
    await client.query('rollback');
  } catch (rollbackErr) {
    throw new AggregateError(
      [cause, rollbackErr],
      'rollback falhou após erro na transação da fila',
    );
  }
}

// Predicado local de propósito: este módulo fica sem imports de runtime para
// rodar direto no Node 22 — ver cabeçalho.
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === '23505'
  );
}
