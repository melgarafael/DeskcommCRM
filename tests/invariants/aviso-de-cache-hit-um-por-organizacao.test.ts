import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import {
  CACHE_ALERT_REF_KIND,
  CACHE_RATIO_METRIC,
  CACHEABLE_INPUT_TOKENS_MIN,
  evaluateCacheHitAlert,
} from "@/lib/agent-engine/obs/metrics";

/**
 * O AVISO DE CACHE HIT É UM SÓ POR ORGANIZAÇÃO, MESMO COM DOIS JOBS AO MESMO TEMPO (#6367).
 *
 * `evaluateCacheHitAlert` deduplica com `insert ... where not exists`, e o
 * `cache_hit_ratio` ficou fora do índice por título da 0539 de propósito (grão
 * próprio: um por organização, sem `ref_id`). No READ COMMITTED, dois comandos
 * que começam antes de o primeiro gravar não se veem, e os dois inserem. E eles
 * começam juntos: o worker roda jobs em paralelo e avalia o alerta ao fim de
 * cada um.
 *
 * A intercalação é forçada com duas transações abertas: cada uma faz a chamada
 * real e só depois as duas gravam. O controle positivo é a mesma dupla de
 * chamadas EM SÉRIE. Molde: `aviso-de-janela-um-por-canal.test.ts` (9729).
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});

const ORG = "6372cace-0000-4000-8000-0000000000a1";
const OUTRA_ORG = "6372cace-0000-4000-8000-0000000000a2";
const KNOBS = { windowMs: 86_400_000, cacheHitAlertThreshold: 0.4, cacheHitAlertMinRuns: 3 };

const ROTULO =
  "-- ---- o aviso de cache hit é um por organização: índice único parcial (migration 9733) ----";
const INDICE = "agent_inbox_cache_hit_um_aberto_por_org_unico";

function blocoDoBaseline(): string {
  const baseline = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8");
  const inicio = baseline.indexOf(ROTULO);
  if (inicio === -1) throw new Error("rótulo da 9733 não encontrado no baseline");
  if (baseline.indexOf(ROTULO, inicio + 1) !== -1) throw new Error("rótulo da 9733 repetido no baseline");
  const fim = baseline.indexOf("\n-- ---- ", inicio + ROTULO.length);
  return baseline.slice(inicio, fim === -1 ? undefined : fim);
}

/** Janela com runs suficientes e razão de 20% nas chamadas cacheáveis: o alerta dispara. */
async function semeiaJanelaRuim(org: string): Promise<void> {
  await pool.query(
    `insert into metrics (organization_id, name, value)
     select $1, $2, 0.2 from generate_series(1, 5)`,
    [org, CACHE_RATIO_METRIC],
  );
  await pool.query(
    `insert into llm_calls (organization_id, purpose, provider, model, input_tokens, cache_read_tokens)
     select $1, 'agent_turn', 'anthropic', 'claude-x', $2, $2 / 5 from generate_series(1, 5)`,
    [org, CACHEABLE_INPUT_TOKENS_MIN * 10],
  );
}

async function abertos(org = ORG): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from agent_inbox_items
      where organization_id = $1 and ref_kind = $2 and status = 'open'`,
    [org, CACHE_ALERT_REF_KIND],
  );
  return rows[0]!.n;
}

// A função recebe `pg.Pool` e só usa `.query`; a transação aberta é um `PoolClient`.
const comoPool = (c: pg.PoolClient): pg.Pool => c as unknown as pg.Pool;

/** Dois jobs no mesmo fim: as duas avaliações reais acontecem antes de qualquer uma gravar. */
async function doisAoMesmoTempo(): Promise<[boolean, boolean]> {
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query("begin");
    await b.query("begin");
    const primeiro = await evaluateCacheHitAlert(comoPool(a), ORG, KNOBS);
    // Com o índice, o segundo espera o primeiro gravar; sem ele, não espera nada.
    const segundo = evaluateCacheHitAlert(comoPool(b), ORG, KNOBS);
    await new Promise((r) => setTimeout(r, 200));
    await a.query("commit");
    const r = await segundo;
    await b.query("commit");
    return [primeiro.alerted, r.alerted];
  } catch (err) {
    await a.query("rollback").catch(() => {});
    await b.query("rollback").catch(() => {});
    throw err;
  } finally {
    a.release();
    b.release();
  }
}

async function limpa(): Promise<void> {
  for (const tabela of ["agent_inbox_items", "metrics", "llm_calls"]) {
    await pool.query(`delete from ${tabela} where organization_id = any($1::uuid[])`, [[ORG, OUTRA_ORG]]);
  }
}

beforeAll(async () => {
  for (const [id, slug] of [
    [ORG, "org-cache-hit-um-por-org"],
    [OUTRA_ORG, "org-cache-hit-um-por-org-vizinha"],
  ]) {
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name)
       values ($1, $2, 'Org Cache Hit', 'Org Cache Hit') on conflict (id) do nothing`,
      [id, slug],
    );
  }
});

beforeEach(async () => {
  await limpa();
  await semeiaJanelaRuim(ORG);
  await semeiaJanelaRuim(OUTRA_ORG);
});

afterAll(async () => {
  await limpa();
  await pool.query("delete from organizations where id = any($1::uuid[])", [[ORG, OUTRA_ORG]]);
  await pool.end();
});

describe("aviso de cache hit: um por organização", () => {
  it("controle: em série, a segunda avaliação não abre outro aviso", async () => {
    expect((await evaluateCacheHitAlert(pool, ORG, KNOBS)).alerted).toBe(true);
    expect((await evaluateCacheHitAlert(pool, ORG, KNOBS)).alerted).toBe(false);
    expect(await abertos()).toBe(1);
  });

  it("dois jobs ao mesmo tempo na mesma organização abrem UM aviso, e o segundo não falha", async () => {
    const [primeiro, segundo] = await doisAoMesmoTempo();
    expect(await abertos(), "dois avisos de cache hit abertos para a mesma organização").toBe(1);
    expect([primeiro, segundo].filter(Boolean)).toHaveLength(1);
  });

  it("a organização vizinha continua com o aviso dela", async () => {
    await evaluateCacheHitAlert(pool, ORG, KNOBS);
    expect((await evaluateCacheHitAlert(pool, OUTRA_ORG, KNOBS)).alerted).toBe(true);
    expect(await abertos(OUTRA_ORG)).toBe(1);
  });

  it("resolvido o aviso, a próxima avaliação ruim abre um novo", async () => {
    await evaluateCacheHitAlert(pool, ORG, KNOBS);
    await pool.query(
      `update agent_inbox_items set status = 'resolved', resolved_at = now()
        where organization_id = $1 and ref_kind = $2`,
      [ORG, CACHE_ALERT_REF_KIND],
    );
    expect((await evaluateCacheHitAlert(pool, ORG, KNOBS)).alerted).toBe(true);
    expect(await abertos()).toBe(1);
  });

  it("a atualização sobre um banco que já tem avisos repetidos deixa o mais antigo e resolve os outros", async () => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(`drop index if exists public.${INDICE}`);
      const { rows: ids } = await c.query<{ id: string }>(
        `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, created_at)
         select $1, 'other', 'warn', 't', 'b', $2, now() - make_interval(mins => 10 - n)
           from generate_series(1, 3) n order by n returning id`,
        [ORG, CACHE_ALERT_REF_KIND],
      );
      const vizinho = (
        await c.query<{ id: string }>(
          `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind)
           values ($1, 'other', 'warn', 't', 'b', $2) returning id`,
          [OUTRA_ORG, CACHE_ALERT_REF_KIND],
        )
      ).rows[0]!.id;

      await c.query(blocoDoBaseline());

      const { rows } = await c.query<{ id: string; status: string; resolved_at: Date | null }>(
        `select id, status, resolved_at from agent_inbox_items
          where organization_id = $1 and ref_kind = $2 order by created_at`,
        [ORG, CACHE_ALERT_REF_KIND],
      );
      expect(rows.filter((r) => r.status === "open").map((r) => r.id)).toEqual([ids[0]!.id]);
      expect(rows.filter((r) => r.status === "resolved" && r.resolved_at !== null)).toHaveLength(2);
      const doVizinho = await c.query<{ status: string }>(`select status from agent_inbox_items where id = $1`, [vizinho]);
      expect(doVizinho.rows[0]!.status, "a passada mexeu no aviso de outra organização").toBe("open");
      const { rows: idx } = await c.query(
        `select 1 from pg_indexes where schemaname = 'public' and indexname = $1`,
        [INDICE],
      );
      expect(idx).toHaveLength(1);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});
