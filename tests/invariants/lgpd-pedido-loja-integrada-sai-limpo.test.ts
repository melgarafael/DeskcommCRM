import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { pedidoDoEvento } from "@/workers/loja-integrada-order-worker";

/**
 * Anonimizar o contato tira o dado pessoal do pedido da Loja Integrada (#5315).
 *
 * O worker grava o pedido em `orders` como `external`, ligado ao contato pelo
 * telefone. A cascata (`fn_lgpd_cascade_redact_contact`, bloco "6. orders")
 * alcança a linha por `contact_id`, mas só REMOVE chaves com nome fixo do
 * payload (`customer`, `shipping_address`, `billing_address`...). Quando o
 * worker gravava o corpo cru (`cliente`, `endereco_entrega`), o pedido saía
 * `is_anonymized = true` com nome, e-mail, telefone e rua dentro — medido aqui.
 *
 * O payload deste teste sai de `pedidoDoEvento`, a MESMA função que o worker
 * usa: se o formato gravado voltar a fugir das chaves que a cascata conhece,
 * este arquivo fica vermelho, sem depender de alguém lembrar de atualizar uma
 * cópia do formato. O pedido da Nuvemshop é o controle.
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

const ORG = "a5315000-0000-4000-8000-000000000001";
const REQ = "a5315000-0000-4000-8000-000000000002";
const CONTATO = "a5315000-0000-4000-8000-000000000003";

/** O que identifica a pessoa — nada disso pode sobrar no pedido anonimizado. */
const PESSOAIS = ["Maria Prova", "maria.prova@exemplo.com.br", "11987654321", "Rua da Prova"];

const CORPO_DO_WEBHOOK = {
  id: 9001,
  numero: "9001",
  valor_total: 259.9,
  cliente: {
    id: 412,
    nome: "Maria Prova",
    email: "maria.prova@exemplo.com.br",
    telefone_celular: "11987654321",
  },
  email: "maria.prova@exemplo.com.br",
  telefone_principal: "11987654321",
  endereco_entrega: { logradouro: "Rua da Prova", numero: "42", cep: "01001000" },
  endereco_cobranca: { logradouro: "Rua da Prova", numero: "42", cep: "01001000" },
  situacao: { codigo: "pedido_pago", aprovado: true },
  itens: [{ sku: "SKU-1", quantidade: 1 }],
};

function eventoDoWebhook(): EventRow {
  return {
    id: "ev-lgpd-5315",
    organization_id: ORG,
    event_type: "loja_integrada.order_created",
    entity_kind: "loja_integrada_webhook",
    entity_id: null,
    payload: CORPO_DO_WEBHOOK,
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: "2026-11-28T17:03:06.000Z",
  };
}

async function pedido(externalId: string) {
  const { rows } = await pool.query<{
    payload: Record<string, unknown>;
    is_anonymized: boolean;
    contact_id: string | null;
  }>(
    `select payload, is_anonymized, contact_id from orders
      where organization_id = $1 and external_id = $2`,
    [ORG, externalId],
  );
  const linha = rows[0];
  if (!linha) throw new Error(`pedido ${externalId} sumiu`);
  return linha;
}

beforeAll(async () => {
  const gravado = pedidoDoEvento(eventoDoWebhook());
  if (!gravado) throw new Error("pedidoDoEvento não traduziu o corpo do webhook");
  // Controle de que o teste tem dado pessoal para a cascata tirar.
  for (const valor of PESSOAIS) expect(JSON.stringify(gravado.payload)).toContain(valor);

  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'lgpd-loja-integrada', 'Org de Prova', 'Org de Prova') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into lgpd_requests (id, organization_id, request_type, source, scope, due_at)
     values ($1, $2, 'redact', 'manual', 'contact', now() + interval '15 days')
     on conflict (id) do nothing`,
    [REQ, ORG],
  );
  await pool.query(
    `insert into contacts (id, organization_id, display_name, phone_number)
     values ($1, $2, 'Maria Prova', '+5511987654321')`,
    [CONTATO, ORG],
  );
  for (const [externalId, provedor, payload] of [
    [gravado.externalId, "external", gravado.payload],
    [
      "7001",
      "nuvemshop",
      {
        id: 7001,
        customer: { name: "Maria Prova", email: "maria.prova@exemplo.com.br" },
        shipping_address: { address: "Rua da Prova" },
      },
    ],
  ] as const) {
    await pool.query(
      `insert into orders (organization_id, external_id, external_provider, customer_external_id,
         contact_id, status, total_cents, payload, ordered_at)
       values ($1, $2, $3, '412', $4, 'paid', 25990, $5::jsonb, now())`,
      [ORG, externalId, provedor, CONTATO, JSON.stringify(payload)],
    );
  }
  await pool.query(`select public.fn_lgpd_cascade_redact_contact($1, $2, $3)`, [
    ORG,
    CONTATO,
    REQ,
  ]);
});

afterAll(async () => {
  await pool.end();
});

describe("anonimizar o contato limpa o pedido da Loja Integrada", () => {
  it("controle: o pedido da Nuvemshop sai sem dado pessoal", async () => {
    const linha = await pedido("7001");
    expect(linha.is_anonymized).toBe(true);
    for (const valor of PESSOAIS) expect(JSON.stringify(linha.payload)).not.toContain(valor);
  });

  it("o pedido gravado no formato do worker é alcançado e sai sem nome, e-mail, telefone e endereço", async () => {
    const linha = await pedido("loja_integrada:9001");
    expect(linha.is_anonymized).toBe(true);
    expect(linha.contact_id).toBeNull();
    for (const valor of PESSOAIS) expect(JSON.stringify(linha.payload)).not.toContain(valor);
    // O operacional fica: o pedido continua sendo um pedido.
    expect(linha.payload).toMatchObject({ id: 9001, platform: "loja_integrada" });
    expect(linha.payload.itens).toEqual([{ sku: "SKU-1", quantidade: 1 }]);
  });
});
