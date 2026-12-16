import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, expect, it, vi } from "vitest";
import { consultarConversasAnteriores, sqlDeLeadsPorOrigem } from "@/lib/relatorios/conversas-e-vendas";
import { janelaDoRelatorio } from "@/lib/relatorios/janela";

const pool = new pg.Pool({
  connectionString: process.env.TEST_DATABASE_URL ??
    `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
});
let cliente: pg.PoolClient;
vi.mock("@/lib/db", () => ({
  query: async (sql: string, parametros: unknown[]) => (await cliente.query(sql, parametros)).rows,
  queryOne: async (sql: string, parametros: unknown[]) => (await cliente.query(sql, parametros)).rows[0],
}));
afterAll(() => pool.end());

// Novembro: um contato sem anúncio, um legado (ad_platform sem carimbo) e um anúncio no próprio dia.
// Depois, em dezembro, o contato sem anúncio clica num anúncio — o carimbo é posterior à entrada.
async function semearNovembro() {
  const org = randomUUID();
  const canal = randomUUID();
  const semAnuncioNaEpoca = randomUUID();
  const legado = randomUUID();
  const anuncioNoCriado = randomUUID();
  const entrada = "2026-11-19T15:00:00Z";
  // Banco de teste mínimo: Leads por origem lê estas colunas. ADD COLUMN IF NOT EXISTS dentro da
  // transação do teste; o rollback desfaz.
  await cliente.query(`alter table public.contacts
    add column if not exists kind text not null default 'person',
    add column if not exists contact_type text not null default 'cliente',
    add column if not exists display_name text`);
  await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status, currency)
    values ($1::uuid, $1::uuid::text, 'Origem QA', 'Origem QA', 'active', 'MXN')`, [org]);
  await cliente.query(`insert into public.contacts (id, organization_id, name, kind, contact_type, created_at, source_metadata) values
    ($1, $4, 'Voltou por anúncio', 'person', 'cliente', $5, '{"ad_platform":"meta_ads","ad_captured_at":"2026-12-15T18:00:00.000Z"}'),
    ($2, $4, 'Legado', 'person', 'cliente', $5, '{"ad_platform":"meta_ads"}'),
    ($3, $4, 'Anúncio no criado', 'person', 'cliente', $5, '{"ad_platform":"meta_ads","ad_captured_at":"2026-11-19T15:00:02.000Z"}')`,
  [semAnuncioNaEpoca, legado, anuncioNoCriado, org, entrada]);
  await cliente.query(`insert into public.channel_sessions (id, organization_id, provider, webchat_public_key, webhook_secret_encrypted)
    values ($1::uuid, $2, 'webchat', $1::uuid::text, 'qa')`, [canal, org]);
  await cliente.query(`insert into public.conversations (organization_id, channel_session_id, contact_id, channel, created_at)
    values ($1, $2, $3, 'webchat', $6), ($1, $2, $4, 'webchat', $6), ($1, $2, $5, 'webchat', $6)`,
  [org, canal, semAnuncioNaEpoca, legado, anuncioNoCriado, entrada]);
  return org;
}

it("a origem de uma conversa de mês fechado não muda quando o contato clica num anúncio depois", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const org = await semearNovembro();
    const novembro = janelaDoRelatorio("2026-11-01", "2026-11-30", "America/Mexico_City");
    const porOrigem = await consultarConversasAnteriores(org, novembro);
    expect(Object.fromEntries(porOrigem.map((l) => [l.origem, l.conversas]))).toEqual({
      sem_origem: 1, meta: 2,
    });
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});

it("Leads por origem de novembro devolve o mesmo resultado depois do clique de dezembro", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const org = await semearNovembro();
    const novembro = janelaDoRelatorio("2026-11-01", "2026-11-30", "America/Mexico_City");
    const [{ totais }] = await cliente.query(sqlDeLeadsPorOrigem, [
      org, novembro.from, novembro.to, "todas", 50, 0,
    ]).then((r) => r.rows);
    expect(totais).toEqual({ sem_origem: 1, meta: 2 });
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});
