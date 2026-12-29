import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * #6779 — `fn_definir_pausa_antes_da_primeira_resposta` troca SÓ a chave nova
 * em `channel_sessions.metadata`, preservando `disabled`, `ai_gate` e o resto.
 *
 * Mede contra Postgres porque o que importa é o `jsonb_set` atômico dentro do
 * `where` (organização, id e não arquivado), e não uma cópia JS dele:
 *
 *   1. ligar/desligar devolve row_count 1 e preserva as demais chaves;
 *   2. arquivado ou de outra organização → 0 e metadata intacto;
 *   3. p_ligado nulo → 22023;
 *   4. só service_role executa (authenticated/anon não).
 */

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG_A = "67790000-0000-4000-8000-00000000000a";
const ORG_B = "67790000-0000-4000-8000-00000000000b";
const CANAL_A = "67790000-0000-4000-8000-0000000000c1";
const CANAL_B = "67790000-0000-4000-8000-0000000000c2";
const CANAL_ARQUIVADO = "67790000-0000-4000-8000-0000000000c3";
const RPC = "public.fn_definir_pausa_antes_da_primeira_resposta(uuid, uuid, boolean)";

const INICIAL = {
  disabled: true,
  ai_gate: "open",
  outro: { x: 1 },
  nao_pausar_antes_da_primeira_resposta: false,
};

async function definir(org: string, canal: string, ligado: boolean | null): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select public.fn_definir_pausa_antes_da_primeira_resposta($1, $2, $3) as n`,
    [org, canal, ligado],
  );
  return rows[0]!.n;
}

async function metadata(canal: string): Promise<Record<string, unknown>> {
  const { rows } = await pool.query<{ metadata: Record<string, unknown> }>(
    `select metadata from channel_sessions where id = $1`,
    [canal],
  );
  return rows[0]!.metadata;
}

beforeAll(async () => {
  for (const [id, slug] of [
    [ORG_A, "pausa-por-conexao-a"],
    [ORG_B, "pausa-por-conexao-b"],
  ]) {
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name) values ($1, $2::text, $2::text, $2::text)`,
      [id, slug],
    );
  }
  for (const [id, org, arquivado] of [
    [CANAL_A, ORG_A, false],
    [CANAL_B, ORG_B, false],
    [CANAL_ARQUIVADO, ORG_A, true],
  ] as const) {
    await pool.query(
      `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, metadata, archived_at)
       values ($1, $2, $3::text, '\\x00'::bytea, $4::jsonb, $5)`,
      [
        id,
        org,
        `sessao-6779-${id.slice(-2)}`,
        JSON.stringify(INICIAL),
        arquivado ? new Date().toISOString() : null,
      ],
    );
  }
});

afterAll(async () => {
  await pool.query(`delete from channel_sessions where organization_id in ($1, $2)`, [ORG_A, ORG_B]);
  await pool.query(`delete from organizations where id in ($1, $2)`, [ORG_A, ORG_B]);
  await pool.end();
});

describe("fn_definir_pausa_antes_da_primeira_resposta", () => {
  it("ligar troca SÓ a chave nova e preserva disabled, ai_gate e demais chaves", async () => {
    expect(await definir(ORG_A, CANAL_A, true)).toBe(1);
    expect(await metadata(CANAL_A)).toEqual({
      ...INICIAL,
      nao_pausar_antes_da_primeira_resposta: true,
    });
  });

  it("idempotente: desligar de novo devolve 1 e mantém as outras chaves", async () => {
    expect(await definir(ORG_A, CANAL_A, false)).toBe(1);
    expect(await definir(ORG_A, CANAL_A, false)).toBe(1);
    expect(await metadata(CANAL_A)).toEqual({
      ...INICIAL,
      nao_pausar_antes_da_primeira_resposta: false,
    });
  });

  it("canal de outra organização → 0 e metadata intacto", async () => {
    const antes = await metadata(CANAL_B);
    expect(await definir(ORG_A, CANAL_B, true)).toBe(0);
    expect(await metadata(CANAL_B)).toEqual(antes);
  });

  it("canal arquivado → 0 e metadata intacto", async () => {
    const antes = await metadata(CANAL_ARQUIVADO);
    expect(await definir(ORG_A, CANAL_ARQUIVADO, true)).toBe(0);
    expect(await metadata(CANAL_ARQUIVADO)).toEqual(antes);
  });

  it("metadata vazio nasce com a chave nova", async () => {
    const id = "67790000-0000-4000-8000-0000000000c4";
    await pool.query(
      `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, metadata)
       values ($1, $2, 'sessao-6779-vazio', '\\x00'::bytea, '{}'::jsonb)`,
      [id, ORG_A],
    );
    try {
      expect(await definir(ORG_A, id, true)).toBe(1);
      expect(await metadata(id)).toEqual({ nao_pausar_antes_da_primeira_resposta: true });
    } finally {
      await pool.query(`delete from channel_sessions where id = $1`, [id]);
    }
  });

  it("p_ligado nulo → 22023", async () => {
    await expect(definir(ORG_A, CANAL_A, null)).rejects.toMatchObject({ code: "22023" });
  });

  it("só service_role executa; authenticated e anon não", async () => {
    const { rows } = await pool.query<{
      auth: boolean;
      anon: boolean;
      service: boolean;
    }>(
      `select has_function_privilege('authenticated', $1, 'EXECUTE') as auth,
              has_function_privilege('anon', $1, 'EXECUTE') as anon,
              has_function_privilege('service_role', $1, 'EXECUTE') as service`,
      [RPC],
    );
    expect(rows[0]).toEqual({ auth: false, anon: false, service: true });
  });
});
