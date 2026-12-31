import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, expect, it, vi } from "vitest";
import { consultarFunilDasConversas } from "@/lib/relatorios/conversas-e-vendas";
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

it("conta os negócios na etapa atual do funil da própria organização", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const [org, outra, canal, meta, google, pessoal, semConversa] = Array.from({ length: 7 }, () => randomUUID());
    const [padrao, segundo, arquivado, alheio] = Array.from({ length: 4 }, () => randomUUID());
    const [novo, proposta, etapaArquivada, posVenda, etapaAlheia] = Array.from({ length: 5 }, () => randomUUID());
    const quando = "2026-11-10T16:00:00Z";
    await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status)
      values ($1::uuid, $1::uuid::text, 'Funil QA', 'Funil QA', 'active'),
        ($2::uuid, $2::uuid::text, 'Outra QA', 'Outra QA', 'active')`, [org, outra]);
    // A organização pode nascer com funil de fábrica: sai de cena para o padrão ser o deste teste.
    await cliente.query("update public.crm_pipelines set is_default = false, is_archived = true where organization_id = any($1)", [[org, outra]]);
    await cliente.query(`insert into public.crm_pipelines (id, organization_id, name, slug, position, is_default, is_archived) values
      ($1, $5, 'Comercial QA', 'comercial_qa', 9000, true, false), ($2, $5, 'Pós-venda QA', 'pos_qa', 8000, false, false),
      ($3, $5, 'Antigo QA', 'antigo_qa', 7000, false, true), ($4, $6, 'Alheio QA', 'alheio_qa', 1, true, false)`,
    [padrao, segundo, arquivado, alheio, org, outra]);
    await cliente.query(`insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position, is_archived) values
      ($1, $6, $8, 'Proposta', 'proposta', 2000, false), ($2, $6, $8, 'Novo', 'novo', 1000, false),
      ($3, $6, $8, 'Velha', 'velha', 500, true), ($4, $6, $9, 'Entrega', 'entrega', 1000, false),
      ($5, $7, $10, 'Alheia', 'alheia', 1000, false)`,
    [proposta, novo, etapaArquivada, posVenda, etapaAlheia, org, outra, padrao, segundo, alheio]);
    await cliente.query(`insert into public.contacts (id, organization_id, name, source_metadata, is_personal) values
      ($1, $5, 'Meta', '{"ad_platform":"meta_ads"}', false), ($2, $5, 'Google', '{"ad_platform":"google_ads"}', false),
      ($3, $5, 'Pessoal', '{}', true), ($4, $5, 'Sem conversa', '{}', false)`, [meta, google, pessoal, semConversa, org]);
    await cliente.query(`insert into public.channel_sessions (id, organization_id, provider, webchat_public_key, webhook_secret_encrypted)
      values ($1::uuid, $2, 'webchat', $1::uuid::text, 'qa')`, [canal, org]);
    for (const contato of [meta, google, pessoal]) {
      await cliente.query(`insert into public.conversations (organization_id, channel_session_id, contact_id, channel, created_at)
        values ($1, $2, $3, 'webchat', $4)`, [org, canal, contato, quando]);
    }
    const negocio = (contato: string | undefined, funil: string | undefined, etapa: string | undefined, criado = quando, naoComercial: string | null = null) =>
      cliente.query(`insert into public.crm_leads (organization_id, contact_id, title, pipeline_id, stage_id, created_at, nao_comercial_em, nao_comercial_motivo)
        values ($1, $2, 'Negócio QA', $3, $4, $5, $6::timestamptz, case when $6::timestamptz is null then null else 'engano' end)`,
      [org, contato, funil, etapa, criado, naoComercial]);
    await negocio(meta, padrao, novo);
    await negocio(google, padrao, proposta);
    await negocio(google, segundo, posVenda);
    // Nenhum destes conta: contato sem conversa, contato pessoal, criado depois do período, não comercial.
    await negocio(semConversa, padrao, novo);
    await negocio(pessoal, padrao, novo);
    await negocio(meta, padrao, novo, "2026-12-05T12:00:00Z");
    await negocio(meta, padrao, novo, quando, quando);

    const janela = janelaDoRelatorio("2026-11-01", "2026-11-30", "UTC");
    const painel = await consultarFunilDasConversas(org!, janela, "todas", "");
    expect(painel.funis.map((f) => f.nome)).toEqual(["Pós-venda QA", "Comercial QA"]);
    expect(painel.selecionado).toBe(padrao);
    expect(painel.etapas).toEqual([
      { id: novo, nome: "Novo", total: 1 },
      { id: proposta, nome: "Proposta", total: 1 },
    ]);

    const soGoogle = await consultarFunilDasConversas(org!, janela, "google", "");
    expect(soGoogle.etapas.map((e) => e.total)).toEqual([0, 1]);

    const outroFunil = await consultarFunilDasConversas(org!, janela, "todas", segundo!);
    expect(outroFunil.etapas).toEqual([{ id: posVenda, nome: "Entrega", total: 1 }]);

    // Funil de outra organização, arquivado ou inexistente cai no padrão, sem erro nem vazamento.
    for (const id of [alheio!, arquivado!, "nao-e-uuid"]) {
      expect(await consultarFunilDasConversas(org!, janela, "todas", id)).toEqual(painel);
    }
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});
