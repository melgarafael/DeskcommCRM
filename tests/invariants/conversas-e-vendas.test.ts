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
    const semNegociacaoComercial = randomUUID();
    const canal = randomUUID();
    const ganho = randomUUID();
    const ganhoComRegistro = randomUUID();
    const quando = "2026-11-10T16:00:00Z";
    await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status, currency)
      values ($1::uuid, $1::uuid::text, 'Painel QA', 'Painel QA', 'active', 'MXN'),
        ($2::uuid, $2::uuid::text, 'Outra QA', 'Outra QA', 'active', 'MXN')`, [org, outra]);
    await cliente.query(`insert into public.contacts (id, organization_id, name, source_metadata) values
      ($1, $5, 'Meta', '{"ad_platform":"meta_ads"}'), ($2, $5, 'Google', '{"ad_platform":"google_ads"}'),
      ($3, $5, 'Fora do recorte', '{}'), ($4, $6, 'Outra organização', '{"ad_platform":"meta_ads"}'),
      ($7, $5, 'Non-commercial only', '{}')`,
    [meta, google, semConversa, alheio, org, outra, semNegociacaoComercial]);
    await cliente.query(`insert into public.channel_sessions (id, organization_id, provider, webchat_public_key, webhook_secret_encrypted)
      values ($1::uuid, $2, 'webchat', $1::uuid::text, 'qa')`, [canal, org]);
    await cliente.query(`insert into public.conversations (organization_id, channel_session_id, contact_id, channel, created_at)
      values ($1, $2, $3, 'webchat', $5), ($1, $2, $4, 'webchat', $5), ($1, $2, $6, 'webchat', $5)`,
    [org, canal, meta, google, quando, semNegociacaoComercial]);
    for (const [id, contato, valor] of [[ganho, meta, 50000], [ganhoComRegistro, google, 99000]]) {
      await cliente.query(`insert into public.crm_leads (id, organization_id, contact_id, title, pipeline_id, stage_id,
        status, currency, value_cents, created_at, closed_at)
        select $1, $2, $3, 'Ganho QA', pipeline_id, id, 'won', 'MXN', $4, $5, $5
        from public.crm_stages where organization_id = $2 and is_won limit 1`, [id, org, contato, valor, quando]);
    }
    const { rows: ineligible } = await cliente.query<{ id: string }>(`
      insert into public.crm_leads (organization_id, contact_id, title, pipeline_id, stage_id,
        status, currency, value_cents, created_at, nao_comercial_em, nao_comercial_motivo)
      select $1, $2, 'Non-commercial', pipeline_id, id, 'open', 'MXN', 120000, $3, $3, 'engano'
        from public.crm_stages where organization_id = $1 and not is_won and not is_lost limit 1
      returning id`, [org, semNegociacaoComercial, quando]);
    expect(ineligible).toHaveLength(1);
    await cliente.query(`insert into public.vendas_registradas (organization_id, lead_id, contact_id, valor_cents, currency, data)
      values ($1, null, $3, 30000, 'MXN', '2026-11-30'),
        ($1, $6, null, 99000, 'MXN', '2026-10-20'),
        ($1, null, $4, 20000, 'MXN', '2026-11-10'),
        ($2, null, $5, 60000, 'MXN', '2026-11-10')`, [org, outra, meta, semConversa, alheio, ganhoComRegistro]);

    const janela = janelaDoRelatorio("2026-11-01", "2026-11-30", "America/Mexico_City");
    const naoComercial = await consultarConversasEVendas(org, janela, "sem_origem", "MXN");
    expect(naoComercial.linhas).toMatchObject([
      { conversas: 1, contatos: 1, em_negociacao: 0, convertidos: 0, vendas: 0, valor_centavos: 0 },
    ]);

    // A generic stage move can leave the non-commercial marker on a closed deal.
    const closed = await cliente.query<{ status: string; nao_comercial_em: Date }>(`
      update public.crm_leads
         set status = 'won', closed_at = $2,
             stage_id = (select id from public.crm_stages where pipeline_id = crm_leads.pipeline_id and is_won limit 1)
       where id = $1 returning status, nao_comercial_em`, [ineligible[0]!.id, quando]);
    expect(closed.rows).toEqual([{ status: "won", nao_comercial_em: new Date(quando) }]);
    const naoComercialGanho = await consultarConversasEVendas(org, janela, "sem_origem", "MXN");
    expect(naoComercialGanho.linhas).toEqual(naoComercial.linhas);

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
