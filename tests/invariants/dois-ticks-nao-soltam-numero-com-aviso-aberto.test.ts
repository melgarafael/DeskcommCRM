/**
 * #6373 — com dois workers, o segundo tick NÃO solta o go-live (nem desfaz o
 * hold de degradação) com o aviso ainda aberto.
 *
 * O `evaluateSession` lia a linha de saúde e o `exists(...)` do aviso aberto no
 * MESMO comando (`for update` + subconsulta). Em READ COMMITTED, o tick B que
 * esperou a trava de A relê a LINHA na versão nova (EvalPlanQual), mas a
 * subconsulta fica na foto do começo do comando: B vê o `health_hold_active`
 * que A escreveu e NÃO vê o item que A inseriu — e cai no ramo errado:
 *
 *   · número novo: solta o go-live — `health_released_at` não volta a nulo,
 *     o efeito é permanente (o número fica no ar com o aviso aberto);
 *   · degradação: desliga o hold de `block_rate` que A acabou de ligar, e o
 *     tick seguinte o liga de novo — o hold fica off por um período do tick.
 *
 * A régua é o SQL do Postgres (o invariante é de ISOLAMENTO entre comandos,
 * não de lógica), então o caso roda dois ticks de verdade — dois pools = dois
 * workers — contra o banco: A preso no `commit` por um gancho, B esperando a
 * trava (`for update`) confirmado no `pg_stat_activity`, e o estado final tem
 * de ser o dos dois ticks EM SÉRIE: número preso, UM aviso aberto.
 */
import pg from "pg";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { channelHealthTick } from "@/lib/agent-engine/health/circuit";

if (!process.env.TEST_DB_CONTAINER) throw new Error("Rode por pnpm test:db");

const CONEXAO = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`;
const admin = new pg.Pool({ connectionString: CONEXAO, max: 3 });

// UUIDs fixos da fixture (padrão da suíte) — org, sessão, contato e conversa.
const ORG = "63730000-0000-4000-8000-000000000001";
const SESSAO = "63730000-0000-4000-8000-000000000011";
const CONTATO = "63730000-0000-4000-8000-000000000021";
const CONVERSA = "63730000-0000-4000-8000-000000000031";

/**
 * Um pool cujo PRIMEIRO `commit` fica pendente até o teste soltar. O tick A
 * segura a trava da linha, liga o hold e insere o item — tudo isso NÃO
 * commitado quando o gancho segura: é exatamente o estado que o tick B encontra
 * ao esperar a trava em produção. O client que sai do pool tem o `query`
 * embrulhado UMA vez (`__comTrava`); o `Pool.query` do pg passa pelo connect.
 *
 * DUAS promessas, papéis distintos: `chegouNoCommit` o GANCHO resolve quando VÊ
 * o `commit` de A (o teste só então solta o tick B); `licenca` é o que o
 * gancho espera ANTES de repassar o `commit` de verdade — o teste a resolve com
 * `soltarCommit()` DEPOIS de ver o B preso na trava. Resolve a licença no
 * momento em que se vê o commit (era o defeito aqui) e o A commita num
 * microtask, antes de o B existir.
 */
function poolComCommitSegurado(): {
  pool: pg.Pool;
  chegouNoCommit: Promise<void>;
  soltarCommit: () => void;
} {
  const pool = new pg.Pool({ connectionString: CONEXAO, max: 1 });
  let avisouTrava: () => void = () => {};
  let soltarCommit: () => void = () => {};
  const chegouNoCommit = new Promise<void>((resolve) => {
    avisouTrava = resolve;
  });
  const licenca = new Promise<void>((resolve) => {
    soltarCommit = resolve;
  });
  const connectOriginal = pool.connect.bind(pool);
  const embrulhar = (client: unknown): pg.PoolClient => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = client as any;
    if (c.__comTrava) return c as pg.PoolClient;
    c.__comTrava = true;
    const queryOriginal = c.query.bind(c);
    c.query = (...args: unknown[]) => {
      const texto =
        typeof args[0] === "string" ? args[0] : (args[0] as { text?: string } | undefined)?.text;
      if (typeof texto === "string" && texto.trim().toLowerCase() === "commit") {
        avisouTrava();
        return (licenca as unknown as Promise<unknown>).then(() =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (queryOriginal as any)(...args),
        );
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (queryOriginal as any)(...args);
    };
    return c as pg.PoolClient;
  };
  // O `Pool.query` do pg chama `connect(cb)` na forma de CALLBACK; o
  // `harness.connect()` do tick usa a forma de PROMESSA — as duas passam aqui.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (pool as any).connect = (
    cb?: (err: Error | null, client?: pg.PoolClient, release?: (err?: Error) => void) => void,
  ): unknown => {
    if (typeof cb === "function") {
      return connectOriginal((err, client, release) => {
        if (err || !client) {
          cb(err ?? null, client, release);
          return;
        }
        cb(null, embrulhar(client), release);
      });
    }
    return connectOriginal().then(embrulhar);
  };
  return { pool, chegouNoCommit, soltarCommit };
}

/** Prova que o tick B está de fato ESPERANDO a trava — sem isto, o B poderia
 * começar depois do commit de A e o caso não mediria a corrida. */
async function esperaBTrocadoNaTrava(errosA: string[], errosB: string[]): Promise<void> {
  const prazo = Date.now() + 15_000;
  while (Date.now() < prazo) {
    const { rows } = await admin.query<{ n: string }>(
      `select count(*)::text as n
         from pg_stat_activity
        where datname = current_database()
          and state = 'active'
          and wait_event_type = 'Lock'
          and query ilike '%for update%'`,
    );
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  // Diagnóstico: o que CADA backend estava fazendo quando o prazo estourou —
  // sem isto, um tick que morreu antes do `for update` fica invisível.
  const { rows: ocupados } = await admin.query<{
    state: string;
    wait_event: string | null;
    query: string;
  }>(
    `select state, wait_event, left(query, 80) as query
       from pg_stat_activity
      where datname = current_database()
      order by pid`,
  );
  const atividade = ocupados
    .map((r) => `[${r.state}/${r.wait_event ?? "-"}] ${r.query.replace(/\s+/g, " ")}`)
    .join(" | ");
  throw new Error(
    `o tick B nunca ficou esperando a trava do for update | tickA-erros=${JSON.stringify(errosA)} tickB-erros=${JSON.stringify(errosB)} | atividade=${atividade}`,
  );
}

/** A linha de saúde do número + o aviso aberto da Central, como ficaram no fim. */
async function estado(): Promise<{
  hold: boolean;
  razao: string | null;
  liberado: boolean;
  avisosAbertos: number;
}> {
  const { rows } = await admin.query<{
    hold: boolean;
    razao: string | null;
    liberado: boolean;
    avisos_abertos: string;
  }>(
    `select h.health_hold_active as hold,
            h.health_hold_reason as razao,
            h.health_released_at is not null as liberado,
            (select count(*) from agent_inbox_items i
              where i.organization_id = h.organization_id
                and i.ref_kind = 'number_health' and i.ref_id = h.channel_session_id
                and i.status = 'open')::text as avisos_abertos
       from channel_session_health h
      where h.organization_id = $1 and h.channel_session_id = $2`,
    [ORG, SESSAO],
  );
  const r = rows[0];
  if (!r) throw new Error("linha de saúde sumiu");
  return {
    hold: r.hold,
    razao: r.razao,
    liberado: r.liberado,
    avisosAbertos: Number(r.avisos_abertos),
  };
}

/** O espelho + o número: org, contato, sessão, conversa e a linha de saúde. */
async function numero(opts: { liberadoHaDias?: number; comEnvioVetado?: boolean }): Promise<void> {
  await admin.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status)
     values ($1, $2, $3, '\\x00'::bytea, 'WORKING')`,
    [SESSAO, ORG, `sessao-6373-${SESSAO.slice(-4)}`],
  );
  await admin.query(
    `insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Lead 6373', $3)`,
    [CONTATO, ORG, "+5511900006373"],
  );
  await admin.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id) values ($1, $2, $3, $4)`,
    [CONVERSA, ORG, CONTATO, SESSAO],
  );
  if (opts.comEnvioVetado) {
    // Um envio vetado na janela + `blockRateMinSends: 1` = block rate 100% ≥ 10%:
    // o circuito de degradação liga o hold de `block_rate` no primeiro tick.
    const jobId = "63730000-0000-4000-8000-000000000041";
    await admin.query(
      `insert into job_queue (id, organization_id, contact_id, kind, payload, status, attempts)
       values ($1, $2, $3, 'inbound_turn', '{}', 'done', 1)`,
      [jobId, ORG, CONTATO],
    );
    await admin.query(
      `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status)
       values ($1, $2, $3, 1, 'hash', 'vetoed')`,
      [ORG, CONTATO, jobId],
    );
  }
  const knobs = opts.comEnvioVetado
    ? JSON.stringify({ blockRateMinSends: 1 })
    : JSON.stringify({ blockRateMinSends: 100 });
  await admin.query(
    `insert into channel_knobs (organization_id, channel_session_id, health_knobs) values ($1, $2, $3::jsonb)`,
    [ORG, SESSAO, knobs],
  );
  await admin.query(
    `insert into channel_session_health
       (organization_id, channel_session_id, status, health_hold_active, health_released_at)
     values ($1, $2, 'WORKING', false, case when $3::int is null then null else now() - make_interval(days => $3::int) end)`,
    [ORG, SESSAO, opts.liberadoHaDias ?? null],
  );
}

beforeEach(async () => {
  // O tick processa TODAS as linhas do espelho: uma linha só por caso mantém os
  // totais do delta inequívocos (o arquivo roda sozinho num banco do molde). E a
  // fixture inteira é recriada por caso — os dois casos usam os MESMOS UUIDs.
  await admin.query(`delete from send_ledger where organization_id = $1`, [ORG]);
  await admin.query(`delete from job_queue where organization_id = $1`, [ORG]);
  await admin.query(`delete from agent_inbox_items where organization_id = $1`, [ORG]);
  await admin.query(`delete from channel_session_health where organization_id = $1`, [ORG]);
  await admin.query(`delete from channel_knobs where organization_id = $1`, [ORG]);
  await admin.query(`delete from conversations where organization_id = $1`, [ORG]);
  await admin.query(`delete from contacts where organization_id = $1`, [ORG]);
  await admin.query(`delete from channel_sessions where organization_id = $1`, [ORG]);
});

beforeAll(async () => {
  await admin.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'dois-ticks-6373', 'Org Dois Ticks LTDA', 'Org Dois Ticks')`,
    [ORG],
  );
});

afterAll(async () => {
  await admin.query(`delete from send_ledger where organization_id = $1`, [ORG]);
  await admin.query(`delete from job_queue where organization_id = $1`, [ORG]);
  await admin.query(`delete from channel_knobs where organization_id = $1`, [ORG]);
  await admin.query(`delete from conversations where organization_id = $1`, [ORG]);
  await admin.query(`delete from channel_session_health where organization_id = $1`, [ORG]);
  await admin.query(`delete from channel_sessions where organization_id = $1`, [ORG]);
  await admin.query(`delete from contacts where organization_id = $1`, [ORG]);
  await admin.query(`delete from organizations where id = $1`, [ORG]);
  await admin.end();
});

describe("#6373 — dois ticks concorrentes com o aviso ainda aberto", () => {
  afterEach(async () => {
    await admin.query(`delete from channel_session_health`);
    await admin.query(`delete from agent_inbox_items where organization_id = $1`, [ORG]);
  });

  it("número novo: o segundo tick não solta o go-live que o primeiro segurou", async () => {
    await numero({});

    const { pool: poolA, chegouNoCommit, soltarCommit } = poolComCommitSegurado();
    const poolB = new pg.Pool({ connectionString: CONEXAO, max: 1 });
    // O tick engole erro de sessão quando ninguém passa `log` — capturado aqui
    // para o diagnóstico: um tick que morreu antes da trava é um teste vazio.
    const errosA: string[] = [];
    const errosB: string[] = [];
    const relatar = (erros: string[], quem: string): void => {
      for (const e of erros) console.error(`tick-${quem}: ${e}`);
    };
    try {
      const tickA = channelHealthTick(poolA, { error: (...a: unknown[]) => void errosA.push(a.map(String).join(" ")) } as never);
      await chegouNoCommit; // A chegou ao commit com o hold go_live e o item NÃO commitados

      const tickB = channelHealthTick(poolB, { error: (...a: unknown[]) => void errosB.push(a.map(String).join(" ")) } as never);
      await esperaBTrocadoNaTrava(errosA, errosB);
      soltarCommit();

      const [rA, rB] = await Promise.all([tickA, tickB]);
      expect(errosA).toEqual([]);
      expect(errosB).toEqual([]);
      // A prende o número e abre o aviso; B só confirma — NADA a liberar.
      expect(rA.held).toBe(1);
      expect(rA.alerts).toBe(1);
      expect(rB.released).toBe(0);

      const fim = await estado();
      // O mesmo estado de dois ticks em série: preso, com o aviso aberto, e o
      // `health_released_at` continua NULO (uma vez liberado, não volta — o
      // efeito do defeito era permanente).
      expect(fim.hold).toBe(true);
      expect(fim.razao).toBe("go_live");
      expect(fim.liberado).toBe(false);
      expect(fim.avisosAbertos).toBe(1);
    } finally {
      relatar(errosA, "A");
      relatar(errosB, "B");
      await Promise.allSettled([poolA.end(), poolB.end()]);
    }
  });

  it("degradação: o segundo tick não desliga o hold de block_rate recém-ligado", async () => {
    await numero({ liberadoHaDias: 60, comEnvioVetado: true });

    const { pool: poolA, chegouNoCommit, soltarCommit } = poolComCommitSegurado();
    const poolB = new pg.Pool({ connectionString: CONEXAO, max: 1 });
    const errosA: string[] = [];
    const errosB: string[] = [];
    const relatar = (erros: string[], quem: string): void => {
      for (const e of erros) console.error(`tick-${quem}: ${e}`);
    };
    try {
      const tickA = channelHealthTick(poolA, { error: (...a: unknown[]) => void errosA.push(a.map(String).join(" ")) } as never);
      await chegouNoCommit; // A chegou ao commit com o hold block_rate e o item NÃO commitados

      const tickB = channelHealthTick(poolB, { error: (...a: unknown[]) => void errosB.push(a.map(String).join(" ")) } as never);
      await esperaBTrocadoNaTrava(errosA, errosB);
      soltarCommit();

      const [rA, rB] = await Promise.all([tickA, tickB]);
      expect(errosA).toEqual([]);
      expect(errosB).toEqual([]);
      expect(rA.held).toBe(1);
      expect(rA.alerts).toBe(1);
      // O hold fica LIGADO: B não tem por que desligá-lo com o aviso aberto.
      expect(rB.released).toBe(0);

      const fim = await estado();
      expect(fim.hold).toBe(true);
      expect(fim.razao).toBe("block_rate");
      expect(fim.liberado).toBe(true); // liberado há 60 dias — não é o go-live
      expect(fim.avisosAbertos).toBe(1);
    } finally {
      relatar(errosA, "A");
      relatar(errosB, "B");
      await Promise.allSettled([poolA.end(), poolB.end()]);
    }
  });
});
