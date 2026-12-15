import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { avisarJanelaFechada, REF_KIND_JANELA } from "@/lib/agent-engine/pacing/aviso-de-janela";

/**
 * O AVISO DE JANELA FECHADA É UM SÓ POR CANAL, MESMO COM DOIS TURNOS AO MESMO TEMPO.
 *
 * `avisarJanelaFechada` deduplica com `insert ... where not exists`: a pergunta
 * e a escrita estão no mesmo comando, mas sem índice que as sustente. No READ
 * COMMITTED, dois comandos que começam antes de o primeiro gravar não se veem, e
 * os dois inserem. E eles começam juntos: o worker roda jobs em paralelo
 * (`runJob` sem await, até `QUEUE_MAX_CONCURRENCY`, 8 por padrão), e a janela
 * fecha para o número inteiro, então os turnos de dois contatos do mesmo canal
 * chegam ao mesmo portão na mesma hora (o domingo desligado de
 * `aviso-de-janela.ts` é exatamente esse cenário: todos os turnos do dia caem ali).
 *
 * A intercalação é forçada com duas transações abertas: cada uma faz a chamada
 * real e só depois as duas gravam. É o mesmo encontro de dois comandos
 * avulsos que se sobrepõem, com a janela alargada para o teste não depender de
 * sorte. O controle positivo é a mesma dupla de chamadas EM SÉRIE.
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

const ORG = "7a11e1a0-0000-4000-8000-0000000000b1";
const CANAL = "7a11e1a0-0000-4000-8000-0000000000ba";
const OUTRO_CANAL = "7a11e1a0-0000-4000-8000-0000000000bb";

const BASE = {
  tenantId: ORG,
  channelSessionId: CANAL,
  abertura: new Date("2026-08-31T10:00:00.000Z"),
  janela: "7h-22h",
  timezone: "America/Sao_Paulo",
  domingoDesligado: true,
};

const ROTULO =
  "-- ---- o aviso de janela fechada é um por canal: índice único parcial (migration 9723) ----";

function blocoDoBaseline(): string {
  const baseline = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8");
  const inicio = baseline.indexOf(ROTULO);
  if (inicio === -1) throw new Error("rótulo da 9723 não encontrado no baseline");
  if (baseline.indexOf(ROTULO, inicio + 1) !== -1) throw new Error("rótulo da 9723 repetido no baseline");
  const fim = baseline.indexOf("\n-- ---- ", inicio + ROTULO.length);
  return baseline.slice(inicio, fim === -1 ? undefined : fim);
}

async function abertos(canal = CANAL): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from agent_inbox_items
      where organization_id = $1 and ref_kind = $2 and ref_id = $3 and status = 'open'`,
    [ORG, REF_KIND_JANELA, canal],
  );
  return rows[0]!.n;
}

/** Dois turnos no mesmo portão: as duas chamadas reais acontecem antes de qualquer uma gravar. */
async function doisAoMesmoTempo(): Promise<[number, number]> {
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query("begin");
    await b.query("begin");
    const primeiro = await avisarJanelaFechada(a, BASE);
    // Com o índice, o segundo espera o primeiro gravar; sem ele, não espera nada.
    const segundo = avisarJanelaFechada(b, BASE);
    await new Promise((r) => setTimeout(r, 200));
    await a.query("commit");
    const n = await segundo;
    await b.query("commit");
    return [primeiro, n];
  } catch (err) {
    await a.query("rollback").catch(() => {});
    await b.query("rollback").catch(() => {});
    throw err;
  } finally {
    a.release();
    b.release();
  }
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'org-aviso-um-por-canal', 'Org Aviso', 'Org Aviso') on conflict (id) do nothing`,
    [ORG],
  );
});

beforeEach(async () => {
  await pool.query("delete from agent_inbox_items where organization_id = $1", [ORG]);
});

afterAll(async () => {
  await pool.query("delete from agent_inbox_items where organization_id = $1", [ORG]);
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("aviso de janela fechada: um por canal", () => {
  it("controle: em série, o segundo turno não abre outro aviso", async () => {
    expect(await avisarJanelaFechada(pool, BASE)).toBe(1);
    expect(await avisarJanelaFechada(pool, BASE)).toBe(0);
    expect(await abertos()).toBe(1);
  });

  it("dois turnos ao mesmo tempo no mesmo canal abrem UM aviso, e o segundo não falha", async () => {
    const [primeiro, segundo] = await doisAoMesmoTempo();
    expect(await abertos(), "dois avisos de janela abertos para o mesmo canal").toBe(1);
    expect(primeiro + segundo).toBe(1);
  });

  it("o canal vizinho continua com o aviso dele", async () => {
    await avisarJanelaFechada(pool, BASE);
    expect(await avisarJanelaFechada(pool, { ...BASE, channelSessionId: OUTRO_CANAL })).toBe(1);
    expect(await abertos(OUTRO_CANAL)).toBe(1);
  });

  it("resolvido o aviso, a próxima janela fechada abre um novo", async () => {
    await avisarJanelaFechada(pool, BASE);
    await pool.query(
      `update agent_inbox_items set status = 'resolved', resolved_at = now()
        where organization_id = $1 and ref_kind = $2`,
      [ORG, REF_KIND_JANELA],
    );
    expect(await avisarJanelaFechada(pool, BASE)).toBe(1);
    expect(await abertos()).toBe(1);
  });

  it("a atualização sobre um banco que já tem avisos repetidos deixa o mais antigo e resolve os outros", async () => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("drop index if exists public.agent_inbox_janela_fechada_aberto_unico");
      const { rows: ids } = await c.query<{ id: string }>(
        `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id, created_at)
         select $1, 'other', 'warn', 't', 'b', $2, $3, now() - make_interval(mins => 10 - n)
           from generate_series(1, 3) n order by n returning id`,
        [ORG, REF_KIND_JANELA, CANAL],
      );
      const vizinho = (
        await c.query<{ id: string }>(
          `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
           values ($1, 'other', 'warn', 't', 'b', $2, $3) returning id`,
          [ORG, REF_KIND_JANELA, OUTRO_CANAL],
        )
      ).rows[0]!.id;

      await c.query(blocoDoBaseline());

      const { rows } = await c.query<{ id: string; status: string; resolved_at: Date | null }>(
        `select id, status, resolved_at from agent_inbox_items
          where organization_id = $1 and ref_kind = $2 and ref_id = $3 order by created_at`,
        [ORG, REF_KIND_JANELA, CANAL],
      );
      expect(rows.filter((r) => r.status === "open").map((r) => r.id)).toEqual([ids[0]!.id]);
      expect(rows.filter((r) => r.status === "resolved" && r.resolved_at !== null)).toHaveLength(2);
      const doVizinho = await c.query<{ status: string }>(`select status from agent_inbox_items where id = $1`, [vizinho]);
      expect(doVizinho.rows[0]!.status, "a passada mexeu no aviso de outro canal").toBe("open");
      const { rows: idx } = await c.query(
        `select 1 from pg_indexes where schemaname = 'public' and indexname = 'agent_inbox_janela_fechada_aberto_unico'`,
      );
      expect(idx).toHaveLength(1);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});
