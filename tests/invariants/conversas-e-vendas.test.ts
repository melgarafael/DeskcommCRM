import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, expect, it, vi } from "vitest";
import { consultarConversasEVendas } from "@/lib/relatorios/conversas-e-vendas";
import { janelaDoRelatorio } from "@/lib/relatorios/janela";

const pool = new pg.Pool({
  connectionString: process.env.TEST_DATABASE_URL ??
    `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
});
let cliente: pg.PoolClient;
vi.mock("@/lib/db", () => ({
  queryOne: async (sql: string, parametros: unknown[]) => (await cliente.query(sql, parametros)).rows[0],
}));
afterAll(() => pool.end());

it("soma as vendas na moeda da organização e por origem, sem duplicar ganhos", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const org = randomUUID();
    const outra = randomUUID();
    const meta = randomUUID();
    const google = randomUUID();
    const semConversa = randomUUID();
    const alheio = randomUUID();
    const canal = randomUUID();
    const ganho = randomUUID();
    const ganhoComRegistro = randomUUID();
    const quando = "2026-11-10T16:00:00Z";
    await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status, currency)
      values ($1::uuid, $1::uuid::text, 'Painel QA', 'Painel QA', 'active', 'MXN'),
        ($2::uuid, $2::uuid::text, 'Outra QA', 'Outra QA', 'active', 'MXN')`, [org, outra]);
    await cliente.query(`insert into public.contacts (id, organization_id, name, source_metadata) values
      ($1, $5, 'Meta', '{"ad_platform":"meta_ads"}'), ($2, $5, 'Google', '{"ad_platform":"google_ads"}'),
      ($3, $5, 'Fora do recorte', '{}'), ($4, $6, 'Outra organização', '{"ad_platform":"meta_ads"}')`,
    [meta, google, semConversa, alheio, org, outra]);
    await cliente.query(`insert into public.channel_sessions (id, organization_id, provider, webchat_public_key, webhook_secret_encrypted)
      values ($1::uuid, $2, 'webchat', $1::uuid::text, 'qa')`, [canal, org]);
    await cliente.query(`insert into public.conversations (organization_id, channel_session_id, contact_id, channel, created_at)
      values ($1, $2, $3, 'webchat', $5), ($1, $2, $4, 'webchat', $5)`, [org, canal, meta, google, quando]);
    for (const [id, contato, valor] of [[ganho, meta, 50000], [ganhoComRegistro, google, 99000]]) {
      await cliente.query(`insert into public.crm_leads (id, organization_id, contact_id, title, pipeline_id, stage_id,
        status, currency, value_cents, created_at, closed_at)
        select $1, $2, $3, 'Ganho QA', pipeline_id, id, 'won', 'MXN', $4, $5, $5
        from public.crm_stages where organization_id = $2 and is_won limit 1`, [id, org, contato, valor, quando]);
    }
    await cliente.query(`insert into public.vendas_registradas (organization_id, lead_id, contact_id, valor_cents, currency, data)
      values ($1, null, $3, 30000, 'MXN', '2026-11-30'),
        ($1, $6, null, 99000, 'MXN', '2026-10-20'),
        ($1, null, $4, 20000, 'MXN', '2026-11-10'),
        ($2, null, $5, 60000, 'MXN', '2026-11-10')`, [org, outra, meta, semConversa, alheio, ganhoComRegistro]);

    const janela = janelaDoRelatorio("2026-11-01", "2026-11-30", "America/Mexico_City");
    const painel = await consultarConversasEVendas(org, janela, "todas", "MXN");
    expect(painel.linhas.filter((l) => l.vendas > 0)).toMatchObject([
      { dia: "2026-11-10", origem: "meta", vendas: 1, valor_centavos: 50000 },
      { dia: "2026-11-30", origem: "meta", vendas: 1, valor_centavos: 30000 },
    ]);
    const googleApenas = await consultarConversasEVendas(org, janela, "google", "MXN");
    expect(googleApenas.linhas).toMatchObject([
      { origem: "google", contatos: 1, convertidos: 1, vendas: 0, valor_centavos: 0 },
    ]);

    await cliente.query(`insert into public.vendas_registradas (organization_id, contact_id, valor_cents, currency, data)
      values ($1, $2, 40000, 'USD', '2026-11-30'), ($1, $2, 0, 'MXN', '2026-11-30')`, [org, google]);
    const recorte = await consultarConversasEVendas(org, janela, "google", "MXN");
    expect(recorte).toMatchObject({
      semValor: 1,
      outraMoeda: 1,
      linhas: [
        { origem: "google", conversas: 1, vendas: 0, valor_centavos: 0 },
        { origem: "google", conversas: 0, vendas: 2, valor_centavos: 0 },
      ],
    });
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});
