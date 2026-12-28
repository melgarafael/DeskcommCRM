import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * LGPD: anonimizar o contato também apaga a faturação da empresa no negócio
 * (#6420, fatia 1; CR do mantenedor no PR #6561).
 *
 * O passo 5 da cascata apagava título, descrição, campos do funil, origem e
 * tags do negócio, mas deixava `billing_company_name`, `billing_tax_id` e
 * `billing_address` legíveis — a razão social, o número fiscal e o endereço
 * fiscal da empresa. O passo 6 já apaga o `billing_address` dos pedidos pelo
 * mesmo motivo: quando a empresa é de um empresário em nome individual, esses
 * campos identificam a pessoa.
 *
 * A anonimização aqui é a RPC de verdade (`fn_lgpd_cascade_redact_contact`),
 * no Postgres de verdade. Valem os negócios que o passo 5 alcança: o do
 * `contact_id` (LEAD_DIRETO) e o ligado por `crm_lead_links` (LEAD_VINCULADO).
 * O negócio vizinho, sem vínculo com o titular, é o controle: fica inteiro.
 * `billing_to` e `billing_address_same_as_delivery` não identificam ninguém e
 * ficam como estão.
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

const ORG = "e9752aaa-0000-4000-8000-000000000001";
const REQ = "e9752aaa-0000-4000-8000-000000000002";
const PIPE = "e9752aaa-0000-4000-8000-000000000003";
const STAGE = "e9752aaa-0000-4000-8000-000000000004";
const CONTATO = "e9752aaa-0000-4000-8000-0000000000c1";
const CONTROLE = "e9752aaa-0000-4000-8000-0000000000c2";
const LEAD_DIRETO = "e9752aaa-0000-4000-8000-0000000000d1";
const LEAD_VINCULADO = "e9752aaa-0000-4000-8000-0000000000d2";
const LEAD_VIZINHO = "e9752aaa-0000-4000-8000-0000000000d3";

const FATURACAO = {
  billing_to: "company",
  billing_company_name: "Joao Empresario (ENI)",
  billing_tax_id: "123456789",
  billing_address: "Rua das Flores 10, Porto",
  billing_address_same_as_delivery: false,
} as const;

type LinhaDaFaturacao = {
  billing_to: string | null;
  billing_company_name: string | null;
  billing_tax_id: string | null;
  billing_address: string | null;
  billing_address_same_as_delivery: boolean;
};

async function faturacaoDoLead(id: string): Promise<LinhaDaFaturacao> {
  const { rows } = await pool.query<LinhaDaFaturacao>(
    `select billing_to, billing_company_name, billing_tax_id, billing_address,
            billing_address_same_as_delivery
       from crm_leads where id = $1 and organization_id = $2`,
    [id, ORG],
  );
  const linha = rows[0];
  if (!linha) throw new Error(`negócio ${id} sumiu`);
  return linha;
}

const SEM_DADOS_DA_EMPRESA = {
  billing_to: "company",
  billing_company_name: null,
  billing_tax_id: null,
  billing_address: null,
  billing_address_same_as_delivery: false,
};

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'faturacao-lgpd-prova', 'Org de Prova', 'Org de Prova') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into lgpd_requests (id, organization_id, request_type, source, scope, due_at)
     values ($1, $2, 'redact', 'manual', 'contact', now() + interval '15 days')
     on conflict (id) do nothing`,
    [REQ, ORG],
  );
  await pool.query(
    `insert into crm_pipelines (id, organization_id, name, slug, is_default)
     values ($1, $2, 'Funil da prova', 'funil-faturacao-lgpd', false) on conflict do nothing`,
    [PIPE, ORG],
  );
  await pool.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
     values ($1, $2, $3, 'Etapa', 'etapa', 1000) on conflict (id) do nothing`,
    [STAGE, ORG, PIPE],
  );
  await pool.query(
    `insert into contacts (id, organization_id, phone_number, name, display_name)
     values ($1, $2, '+5511999999751', 'Joao Titular', 'Joao Titular'),
            ($3, $2, '+5511999999752', 'Vizinho Controle', 'Vizinho Controle')
     on conflict (id) do nothing`,
    [CONTATO, ORG, CONTROLE],
  );
  for (const [id, contactId, title] of [
    [LEAD_DIRETO, CONTATO, "Compra do Joao"],
    [LEAD_VINCULADO, CONTROLE, "Venda para o Joao (pessoa relacionada)"],
    [LEAD_VIZINHO, CONTROLE, "Negócio do vizinho"],
  ] as const) {
    await pool.query(
      `insert into crm_leads
         (id, organization_id, pipeline_id, stage_id, contact_id, title, status,
          billing_to, billing_company_name, billing_tax_id, billing_address,
          billing_address_same_as_delivery)
       values ($1, $2, $3, $4, $5, $6, 'open', $7, $8, $9, $10, $11)
       on conflict (id) do nothing`,
      [
        id,
        ORG,
        PIPE,
        STAGE,
        contactId,
        title,
        FATURACAO.billing_to,
        FATURACAO.billing_company_name,
        FATURACAO.billing_tax_id,
        FATURACAO.billing_address,
        FATURACAO.billing_address_same_as_delivery,
      ],
    );
  }
  await pool.query(
    `insert into crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind, metadata)
     values ($1, $2, 'contact', $3, 'related', '{"papel":"Comprador"}'::jsonb)
     on conflict do nothing`,
    [ORG, LEAD_VINCULADO, CONTATO],
  );
});

afterAll(async () => {
  await pool.query(`delete from crm_lead_links where organization_id = $1`, [ORG]);
  await pool.query(`delete from crm_leads where organization_id = $1`, [ORG]);
  await pool.query(`delete from contacts where organization_id = $1`, [ORG]);
  await pool.query(`delete from lgpd_requests where organization_id = $1`, [ORG]);
  await pool.query(`delete from crm_stages where organization_id = $1`, [ORG]);
  await pool.query(`delete from crm_pipelines where organization_id = $1`, [ORG]);
  await pool.query(`delete from organizations where id = $1`, [ORG]);
  await pool.end();
});

describe("LGPD: a faturação da empresa do negócio sai junto do titular", () => {
  it("a anonimização pela RPC zera razão social, número fiscal e endereço fiscal nos dois caminhos do passo 5; o vizinho fica", async () => {
    expect(await faturacaoDoLead(LEAD_DIRETO)).toEqual(FATURACAO);
    expect(await faturacaoDoLead(LEAD_VINCULADO)).toEqual(FATURACAO);
    expect(await faturacaoDoLead(LEAD_VIZINHO)).toEqual(FATURACAO);

    await pool.query(`select fn_lgpd_cascade_redact_contact($1, $2, $3)`, [ORG, CONTATO, REQ]);

    // Os dois negócios que o passo 5 alcança: o do contact_id e o ligado por crm_lead_links.
    expect(await faturacaoDoLead(LEAD_DIRETO)).toEqual(SEM_DADOS_DA_EMPRESA);
    expect(await faturacaoDoLead(LEAD_VINCULADO)).toEqual(SEM_DADOS_DA_EMPRESA);
    // O controle não é do titular e não tem vínculo: continua com a faturação inteira.
    expect(await faturacaoDoLead(LEAD_VIZINHO)).toEqual(FATURACAO);
  });
});
