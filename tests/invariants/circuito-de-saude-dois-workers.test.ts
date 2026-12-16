import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { channelHealthTick } from "@/lib/agent-engine/health/circuit";

/**
 * #6373 — dois workers rodando o tick do circuito de saúde ao mesmo tempo têm de
 * chegar ao MESMO estado de dois ticks em série: número preso, um aviso aberto.
 *
 * O `select ... for update` serializa os dois ticks na linha de
 * `channel_session_health`. Em READ COMMITTED, o tick que esperou a trava relê a
 * linha na versão nova, mas uma subconsulta do MESMO comando continua com a foto
 * do começo dele: se o "tem aviso aberto?" vier dali, o 2º tick vê o hold que o
 * 1º ligou sem ver o aviso que o 1º criou, e solta o número.
 *
 * A ordem é forçada, não sorteada: o tick A para no `commit` (depois de ligar o
 * hold e inserir o aviso), o tick B só segue quando o `pg_stat_activity` mostra
 * que ele está esperando a trava, e só então o `commit` de A é solto.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const novoPool = (): pg.Pool =>
  new pg.Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`, max: 2 });

const db = novoPool();

const ORG = "6373aaaa-0000-4000-8000-000000000001";
const id = (n: number): string => `6373aaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
let seq = 100;

/** Um número com conversa; `liberado` = já passou pelo go-live (circuito de degradação). */
async function numero(opts: { liberado: boolean; vetados?: number }): Promise<string> {
  const sessao = id((seq += 1));
  const contato = id((seq += 1));
  await db.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status)
     values ($1, $2, $3, '\\x00'::bytea, 'WORKING')`,
    [sessao, ORG, `sessao-6373-${seq}`],
  );
  await db.query(`insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Lead 6373', $3)`, [
    contato,
    ORG,
    `+55119637${String(seq).padStart(4, "0")}`,
  ]);
  await db.query(`insert into conversations (organization_id, contact_id, channel_session_id) values ($1, $2, $3)`, [
    ORG,
    contato,
    sessao,
  ]);
  await db.query(
    `insert into channel_session_health (organization_id, channel_session_id, status, health_released_at)
     values ($1, $2, 'WORKING', case when $3 then now() - interval '60 days' end)`,
    [ORG, sessao, opts.liberado],
  );
  if (opts.vetados) {
    await db.query(
      `insert into channel_knobs (organization_id, channel_session_id, health_knobs)
       values ($1, $2, '{"blockRateMinSends": 1}'::jsonb)`,
      [ORG, sessao],
    );
    for (let i = 0; i < opts.vetados; i += 1) {
      const { rows } = await db.query<{ id: string }>(
        `insert into job_queue (organization_id, contact_id, kind, payload, status)
         values ($1, $2, 'followup_turn', '{}'::jsonb, 'done') returning id`,
        [ORG, contato],
      );
      await db.query(
        `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status)
         values ($1, $2, $3, 0, 'h', 'vetoed')`,
        [ORG, contato, rows[0]!.id],
      );
    }
  }
  return sessao;
}

async function estado(sessao: string) {
  const { rows } = await db.query<{ hold: string | null; liberado: boolean; avisos: number }>(
    `select case when h.health_hold_active then h.health_hold_reason end as hold,
            h.health_released_at is not null as liberado,
            (select count(*)::int from agent_inbox_items i
              where i.organization_id = h.organization_id and i.ref_kind = 'number_health'
                and i.ref_id = h.channel_session_id and i.status = 'open') as avisos
       from channel_session_health h
      where h.organization_id = $1 and h.channel_session_id = $2`,
    [ORG, sessao],
  );
  return rows[0]!;
}

/**
 * Um "worker" cujo tick para no `commit` da avaliação de `alvo` até `soltar()`.
 * Só o connect sem callback (o do `evaluateSession`) é embrulhado; o `pool.query`
 * do pg-pool usa o connect com callback e segue intocado.
 */
function workerQueParaNoCommit(alvo: string) {
  const pool = novoPool();
  let soltar!: () => void;
  const solto = new Promise<void>((r) => (soltar = r));
  let chegou!: () => void;
  const noCommit = new Promise<void>((r) => (chegou = r));
  let usado = false;
  const connectOriginal = pool.connect.bind(pool) as (...a: unknown[]) => unknown;
  (pool as unknown as { connect: (...a: unknown[]) => unknown }).connect = (...args: unknown[]) => {
    if (args.length > 0) return connectOriginal(...args);
    return (connectOriginal() as Promise<pg.PoolClient>).then((client) => {
      const queryOriginal = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
      let doAlvo = false;
      (client as unknown as { query: (...a: unknown[]) => Promise<unknown> }).query = async (...q: unknown[]) => {
        const [sql, params] = q as [unknown, unknown[] | undefined];
        if (typeof sql === "string" && sql.includes("for update") && params?.[1] === alvo) doAlvo = true;
        if (sql === "commit" && doAlvo && !usado) {
          usado = true;
          chegou();
          await solto;
        }
        return queryOriginal(...q);
      };
      const release = client.release.bind(client);
      client.release = (err?: Error | boolean) => {
        client.query = queryOriginal as typeof client.query;
        return release(err);
      };
      return client;
    });
  };
  return { pool, noCommit, soltar: () => soltar() };
}

async function esperarTravaDoOutro(): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where wait_event_type = 'Lock' and query like '%channel_session_health%for update%'`,
    );
    if (rows[0]!.n > 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("o tick B nunca chegou a esperar a trava do tick A");
}

/** Os dois ticks na ordem do relato; devolve o retorno de cada um. */
async function doisWorkers(alvo: string) {
  const a = workerQueParaNoCommit(alvo);
  const b = novoPool();
  try {
    const tickA = channelHealthTick(a.pool);
    await a.noCommit;
    const tickB = channelHealthTick(b);
    await esperarTravaDoOutro();
    a.soltar();
    return await Promise.all([tickA, tickB]);
  } finally {
    a.soltar();
    await a.pool.end();
    await b.end();
  }
}

beforeAll(async () => {
  await db.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, 'org-6373', 'Org 6373 LTDA', 'Org 6373')`,
    [ORG],
  );
});

// Cada caso olha só o próprio número: o tick avalia todas as linhas de saúde.
beforeEach(async () => {
  await db.query("delete from channel_session_health where organization_id = $1", [ORG]);
});

afterAll(async () => {
  await db.end();
});

describe("número novo (go-live) com dois workers", () => {
  it("controle: dois ticks em série deixam o número preso com um aviso", async () => {
    const sessao = await numero({ liberado: false });
    await channelHealthTick(db);
    await channelHealthTick(db);
    expect(await estado(sessao)).toEqual({ hold: "go_live", liberado: false, avisos: 1 });
  });

  it("o 2º tick concorrente não solta o go-live com o aviso aberto", async () => {
    const sessao = await numero({ liberado: false });
    const [r1, r2] = await doisWorkers(sessao);
    expect(r1).toMatchObject({ held: 1, alerts: 1 });
    expect(r2).toMatchObject({ held: 0, released: 0, alerts: 0 });
    expect(await estado(sessao)).toEqual({ hold: "go_live", liberado: false, avisos: 1 });
  });
});

describe("número degradado com dois workers", () => {
  it("controle: dois ticks em série deixam o hold de block_rate com um aviso", async () => {
    const sessao = await numero({ liberado: true, vetados: 1 });
    await channelHealthTick(db);
    await channelHealthTick(db);
    expect(await estado(sessao)).toEqual({ hold: "block_rate", liberado: true, avisos: 1 });
  });

  it("o 2º tick concorrente não desfaz o hold que o 1º acabou de ligar", async () => {
    const sessao = await numero({ liberado: true, vetados: 1 });
    const [r1, r2] = await doisWorkers(sessao);
    expect(r1).toMatchObject({ held: 1, alerts: 1 });
    expect(r2).toMatchObject({ held: 0, released: 0, alerts: 0 });
    expect(await estado(sessao)).toEqual({ hold: "block_rate", liberado: true, avisos: 1 });
  });
});
