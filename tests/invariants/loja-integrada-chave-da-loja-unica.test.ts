import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * A chave da loja da Loja Integrada é única na instalação (migration 9714).
 *
 * O webhook acha a empresa pelo número da loja (`store_metadata->>'store_id'`),
 * então um número aponta para uma integração só. O índice parcial
 * `tenant_integrations_loja_integrada_store_key` é a regra; a action de conexão
 * traduz a recusa (23505) em mensagem na tela. Controles: a mesma empresa
 * regrava a própria conexão, e o mesmo número em OUTRO provedor não conflita.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG_A = "a5315000-0000-4000-8000-0000000000a1";
const ORG_B = "a5315000-0000-4000-8000-0000000000b1";

function conectar(org: string, provedor: string, loja: string) {
  return pool.query(
    `insert into tenant_integrations (organization_id, provider, oauth_access_token_encrypted,
       webhook_secret_encrypted, status, store_metadata)
     values ($1, $2, '\\x00', '\\x00', 'healthy', jsonb_build_object('store_id', $3::text))
     on conflict (organization_id, provider)
       do update set store_metadata = excluded.store_metadata`,
    [org, provedor, loja],
  );
}

beforeAll(async () => {
  for (const [id, slug] of [
    [ORG_A, "loja-unica-a"],
    [ORG_B, "loja-unica-b"],
  ] as const) {
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name)
       values ($1, $2, 'Org de Prova', 'Org de Prova') on conflict (id) do nothing`,
      [id, slug],
    );
  }
  await conectar(ORG_A, "loja_integrada", "12345");
});

afterAll(async () => {
  await pool.end();
});

describe("a chave da loja da Loja Integrada é única na instalação", () => {
  it("outra empresa não grava o mesmo número de loja", async () => {
    await expect(conectar(ORG_B, "loja_integrada", "12345")).rejects.toMatchObject({
      code: "23505",
      constraint: "tenant_integrations_loja_integrada_store_key",
    });
  });

  it("controle: a mesma empresa regrava a própria conexão", async () => {
    await expect(conectar(ORG_A, "loja_integrada", "12345")).resolves.toBeTruthy();
  });

  it("controle: o mesmo número em outro provedor não conflita", async () => {
    await expect(conectar(ORG_B, "nuvemshop", "12345")).resolves.toBeTruthy();
  });
});
