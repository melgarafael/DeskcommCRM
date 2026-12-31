import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, expect, it, vi } from "vitest";
import { consultarConversasEVendas, type LinhaDoPainel } from "@/lib/relatorios/conversas-e-vendas";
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

function somar(linhas: LinhaDoPainel[]) {
  const total = { conversas: 0, contatos: 0, em_negociacao: 0, convertidos: 0, vendas: 0, valor_centavos: 0 };
  for (const linha of linhas) {
    for (const chave of Object.keys(total) as (keyof typeof total)[]) total[chave] += linha[chave];
  }
  return total;
}

// Dois números da mesma organização. A Ana escreve sem anúncio para o primeiro e, dias depois, clica
// num anúncio que abre o segundo: duas conversas no mês, cada uma com a sua origem, e uma pessoa só.
it("contato com conversas de duas origens no período conta uma vez, e a venda dele também", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const org = randomUUID();
    const [numero1, numero2] = [randomUUID(), randomUUID()];
    const [ana, bruno, carla, davi] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status, currency)
      values ($1::uuid, $1::uuid::text, 'Uma vez QA', 'Uma vez QA', 'active', 'BRL')`, [org]);
    for (const [id, nome] of [[ana, "Ana"], [bruno, "Bruno"], [carla, "Carla"], [davi, "Davi"]]) {
      await cliente.query("insert into public.contacts (id, organization_id, name) values ($1, $2, $3)", [id, org, nome]);
    }
    for (const numero of [numero1, numero2]) {
      await cliente.query(`insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ($1::uuid, $2, $1::uuid::text, 'qa')`, [numero, org]);
    }
    for (const [contato, instante] of [[ana, "2026-11-12T15:00:01.000Z"], [bruno, "2026-11-10T15:00:01.000Z"]]) {
      await cliente.query("select public.fn_estampar_atribuicao_de_anuncio($1::uuid, $2::uuid, 'meta_ads', $3::jsonb)",
        [org, contato, JSON.stringify({ ad_platform: "meta_ads", ad_captured_at: instante })]);
    }
    for (const [contato, numero, quando] of [
      [ana, numero1, "2026-11-05T15:00:00Z"], [ana, numero2, "2026-11-12T15:00:00Z"],
      [bruno, numero2, "2026-11-10T15:00:00Z"],
      [carla, numero1, "2026-11-08T15:00:00Z"],
      [davi, numero1, "2026-11-06T15:00:00Z"], [davi, numero2, "2026-11-14T15:00:00Z"],
    ]) {
      await cliente.query(`insert into public.conversations (organization_id, channel_session_id, contact_id, created_at)
        values ($1, $2, $3, $4)`, [org, numero, contato, quando]);
    }
    for (const [contato, centavos, quando] of [
      [ana, 100000, "2026-11-20T15:00:00Z"], [bruno, 50000, "2026-11-22T15:00:00Z"],
    ]) {
      await cliente.query(`insert into public.crm_leads (organization_id, contact_id, title, pipeline_id, stage_id,
        status, currency, value_cents, created_at, closed_at)
        select $1, $2, 'Ganho QA', pipeline_id, id, 'won', 'BRL', $3, $4, $4
        from public.crm_stages where organization_id = $1 and is_won limit 1`, [org, contato, centavos, quando]);
    }
    await cliente.query(`insert into public.vendas_registradas (organization_id, contact_id, valor_cents, currency, data)
      values ($1, $2, 20000, 'BRL', '2026-11-21')`, [org, ana]);

    const janela = janelaDoRelatorio("2026-11-01", "2026-11-30", "America/Sao_Paulo");
    const { linhas } = await consultarConversasEVendas(org, janela, "todas", "BRL");

    // 6 conversas de 4 pessoas; 2 compraram: Ana (1.000 + 200) e Bruno (500).
    expect(somar(linhas)).toEqual({
      conversas: 6, contatos: 4, em_negociacao: 2, convertidos: 2, vendas: 3, valor_centavos: 170000,
    });
    // A Ana fica no dia e na origem da primeira conversa dela no período: 05/11, sem anúncio.
    expect(linhas.find((l) => l.dia === "2026-11-05")).toMatchObject({ origem: "sem_origem", contatos: 1, convertidos: 1 });
    expect(linhas.find((l) => l.dia === "2026-11-12")).toMatchObject({ origem: "meta", conversas: 1, contatos: 0 });
    expect(somar(linhas.filter((l) => l.origem === "sem_origem"))).toMatchObject({ contatos: 3, vendas: 2, valor_centavos: 120000 });
    expect(somar(linhas.filter((l) => l.origem === "meta"))).toMatchObject({ contatos: 1, vendas: 1, valor_centavos: 50000 });

    // Com filtro, o recorte segue o mesmo: quem teve conversa nova daquela origem no período.
    const soMeta = await consultarConversasEVendas(org, janela, "meta", "BRL");
    expect(somar(soMeta.linhas)).toEqual({
      conversas: 2, contatos: 2, em_negociacao: 2, convertidos: 2, vendas: 3, valor_centavos: 170000,
    });
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});
