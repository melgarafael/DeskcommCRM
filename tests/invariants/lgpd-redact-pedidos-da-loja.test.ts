/**
 * O `customers/redact` da Nuvemshop alcança os pedidos do titular que a loja
 * lista e os gravados com o id dele, inclusive os que não têm `contact_id`.
 *
 * O worker, a cascata e o banco são os reais (baseline efêmero); o
 * `pgComoSupabase` troca só o transporte. O `request_payload` tem a forma que a
 * rota `customer-redact` grava a partir do corpo documentado pela Nuvemshop
 * (resources/webhook, "Required Webhooks": `orders_to_redact`).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/email/roteador", () => ({ sendEmail: vi.fn(async () => ({ ok: true, id: "m1" })) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
// A loja: só o transporte da API é trocado; o worker de pedidos e o banco são os reais.
const loja = vi.hoisted(() => ({ corpo: {} as Record<string, unknown> }));
vi.mock("@/lib/nuvemshop/credenciais", () => ({
  credenciaisDaLoja: async () => ({ storeId: "123", accessToken: "token" }),
}));
vi.mock("@/lib/nuvemshop/limite-de-requisicoes", () => ({
  comLimiteDaLoja: <T>(_loja: string, fn: () => Promise<T>) => fn(),
}));
vi.mock("@/lib/nuvemshop/api-client", () => ({
  NuvemshopApiClient: class {
    async get() {
      return loja.corpo;
    }
  },
}));

if (!process.env.TEST_DB_CONTAINER) throw new Error("rode via pnpm test:db");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});
const database = pgComoSupabase(pool);

import type { EventRow } from "@/lib/event-log/dispatcher";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";
import { processNuvemshopOrderCreated } from "@/workers/nuvemshop-order-worker";

const ORG = "0a7d0000-0000-4000-8000-000000000001";
const VIZINHA = "0a7d0000-0000-4000-8000-000000000002";
const LOJA_INTEIRA = "0a7d0000-0000-4000-8000-000000000003";
const CONTATO = "0a7d0000-1111-4000-8000-000000000001";
const CONTATO_NOVO = "0a7d0000-1111-4000-8000-000000000002";
const CONTATO_DA_LOJA = "0a7d0000-1111-4000-8000-000000000003";
const PEDIDO_DA_LOJA = "0a7d0000-2222-4000-8000-000000000003";
const PEDIDO_COM_FICHA = "0a7d0000-2222-4000-8000-000000000001";
const PEDIDO_SEM_FICHA = "0a7d0000-2222-4000-8000-000000000002";
const PEDIDO_DE_NOVO = "0a7d0000-2222-4000-8000-000000000004";
const RECEBIDO = "2026-12-01T12:00:00.000Z";
const DUE = "2026-12-22T00:00:00.000Z";

async function pedidoDaLoja(
  org: string,
  externalId: string,
  cliente: string | null,
  contato: string | null,
): Promise<void> {
  await pool.query(
    `insert into orders (organization_id, external_id, external_provider, customer_external_id,
                         contact_id, status, total_cents, ordered_at, payload)
     values ($1, $2, 'nuvemshop', $3, $4, 'paid', 9900, now(), $5::jsonb)`,
    [org, externalId, cliente, contato, JSON.stringify({ id: Number(externalId), customer: { id: cliente } })],
  );
}

async function pedidoLgpd(
  id: string,
  contato: string | null,
  cliente: string,
  listados: number[],
  org = ORG,
  tipo: "redact" | "store_redact" = "redact",
  escopo: "contact" | "tenant" = "contact",
) {
  await pool.query(
    `insert into lgpd_requests
       (id, organization_id, request_type, source, contact_id, external_customer_id, status,
        received_at, due_at, request_payload, scope)
     values ($1, $2, $8, 'nuvemshop', $3, $4, 'received', $5, $6, $7::jsonb, $9)`,
    [
      id,
      org,
      contato,
      cliente,
      RECEBIDO,
      DUE,
      JSON.stringify({ customer: { id: Number(cliente) }, store_id: "123", orders_to_redact: listados }),
      tipo,
      escopo,
    ],
  );
}

type Linha = { customer_external_id: string | null; contact_id: string | null; is_anonymized: boolean; payload: Record<string, unknown> };
async function pedido(org: string, externalId: string): Promise<Linha> {
  const { rows } = await pool.query(
    `select customer_external_id, contact_id, is_anonymized, payload
       from orders where organization_id = $1 and external_id = $2`,
    [org, externalId],
  );
  return rows[0] as Linha;
}

function evento(pedidoId: string, org = ORG, escopo = "contact"): EventRow {
  return {
    id: randomUUID(),
    organization_id: org,
    event_type: "lgpd.redact_received",
    entity_kind: "lgpd_request",
    entity_id: pedidoId,
    payload: { request_id: pedidoId, scope: escopo },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  } as EventRow;
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id, slug, legal_name, display_name)
     values ($1, $2, 'Loja', 'Loja'), ($3, $4, 'Vizinha', 'Vizinha'), ($5, $6, 'Inteira', 'Inteira')`,
    [ORG, `loja-${ORG}`, VIZINHA, `vizinha-${VIZINHA}`, LOJA_INTEIRA, `inteira-${LOJA_INTEIRA}`],
  );
  await pool.query(
    `insert into contacts(id, organization_id, name, display_name, email)
     values ($1, $2, 'Titular', 'Titular', 'titular@exemplo.test'),
            ($3, $4, 'Cliente', 'Cliente', 'cliente@exemplo.test')`,
    [CONTATO, ORG, CONTATO_DA_LOJA, LOJA_INTEIRA],
  );
  // Loja que pede a exclusão inteira: um pedido com cada tipo de vínculo.
  await pedidoDaLoja(LOJA_INTEIRA, "1", "11", null);
  await pedidoDaLoja(LOJA_INTEIRA, "2", null, CONTATO_DA_LOJA);
  await pedidoDaLoja(LOJA_INTEIRA, "3", null, null);
  await pedidoLgpd(PEDIDO_DA_LOJA, null, "0", [], LOJA_INTEIRA, "store_redact", "tenant");
  // Titular 456, com ficha: um pedido ligado ao contato, um que chegou antes da
  // ficha (sem contact_id) e um listado pela loja sem o id do cliente.
  await pedidoDaLoja(ORG, "213", "456", CONTATO);
  await pedidoDaLoja(ORG, "3415", "456", null);
  await pedidoDaLoja(ORG, "21515", null, null);
  // Titular 555, sem ficha nenhuma.
  await pedidoDaLoja(ORG, "700", "555", null);
  // Controles: outro cliente da mesma loja e o mesmo número em outra organização.
  await pedidoDaLoja(ORG, "999", "888", null);
  await pedidoDaLoja(VIZINHA, "3415", "456", null);

  await pedidoLgpd(PEDIDO_COM_FICHA, CONTATO, "456", [213, 3415, 21515]);
  await pedidoLgpd(PEDIDO_SEM_FICHA, null, "555", []);
});

afterAll(async () => {
  const orgs = [ORG, VIZINHA, LOJA_INTEIRA];
  await pool.query("delete from orders where organization_id = any($1)", [orgs]);
  await pool.query("delete from lgpd_requests where organization_id = any($1)", [orgs]);
  await pool.query("delete from storage_redaction_queue where organization_id = any($1)", [orgs]);
  await pool.query("delete from contacts where organization_id = any($1)", [orgs]);
  await pool.query("delete from organizations where id = any($1)", [orgs]);
  await pool.end();
});

describe("customers/redact da Nuvemshop: os pedidos do titular", () => {
  it("com ficha: os três pedidos perdem o vínculo com a pessoa, inclusive os sem contact_id", async () => {
    const r = await processLgpdRedact(evento(PEDIDO_COM_FICHA));
    expect(r.status).toBe("ok");

    for (const externalId of ["213", "3415", "21515"]) {
      const linha = await pedido(ORG, externalId);
      expect(linha, `pedido ${externalId}`).toMatchObject({
        customer_external_id: null,
        contact_id: null,
        is_anonymized: true,
      });
      expect(linha.payload).not.toHaveProperty("customer");
    }
  });

  it("sem ficha: o pedido gravado com o id do titular também perde o vínculo", async () => {
    const r = await processLgpdRedact(evento(PEDIDO_SEM_FICHA));
    expect(r.detail).toBe("pending_review_no_local_footprint");

    expect(await pedido(ORG, "700")).toMatchObject({
      customer_external_id: null,
      is_anonymized: true,
    });
  });

  it("reentrega do pedido depois do redact não religa o pedido à pessoa", async () => {
    // A ficha do cliente voltou a existir (nova compra, novo cadastro) e a loja
    // reenvia o pedido já anonimizado.
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, source, source_metadata)
       values ($1, $2, 'Titular de novo', 'Titular de novo', 'nuvemshop', '{"nuvemshop_customer_id":"456"}'::jsonb)`,
      [CONTATO_NOVO, ORG],
    );
    loja.corpo = {
      id: 3415,
      status: "open",
      payment_status: "paid",
      total: "99.00",
      currency: "BRL",
      created_at: "2026-11-30T12:00:00+0000",
      customer: { id: 456, email: "titular@exemplo.test", phone: "+5511999990000" },
    };
    const r = await processNuvemshopOrderCreated({
      id: randomUUID(),
      organization_id: ORG,
      event_type: "nuvemshop.order_updated",
      entity_kind: "order",
      entity_id: null,
      payload: { store_id: 123, event: "order/updated", id: 3415 },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    } as unknown as EventRow);
    expect(r.status).toBe("ok");

    expect(await pedido(ORG, "3415")).toMatchObject({
      customer_external_id: null,
      contact_id: null,
      is_anonymized: true,
    });
  });

  it("pedido já anonimizado que voltou a ter vínculo é limpo de novo", async () => {
    await pool.query(
      "update orders set customer_external_id = '456', contact_id = null where organization_id = $1 and external_id = '3415'",
      [ORG],
    );
    await pedidoLgpd(PEDIDO_DE_NOVO, null, "456", [3415]);
    await processLgpdRedact(evento(PEDIDO_DE_NOVO));

    expect(await pedido(ORG, "3415")).toMatchObject({
      customer_external_id: null,
      contact_id: null,
      is_anonymized: true,
    });
  });

  it("controles: outro cliente e outra organização ficam intactos", async () => {
    expect(await pedido(ORG, "999")).toMatchObject({ customer_external_id: "888", is_anonymized: false });
    expect(await pedido(VIZINHA, "3415")).toMatchObject({ customer_external_id: "456", is_anonymized: false });
  });
});

describe("store/redact: a loja inteira", () => {
  it("todo pedido da organização perde o vínculo antes de a organização virar 'redacted'", async () => {
    const r = await processLgpdRedact(evento(PEDIDO_DA_LOJA, LOJA_INTEIRA, "tenant"));
    expect(r.detail).toBe("tenant_completed");

    for (const externalId of ["1", "2", "3"]) {
      expect(await pedido(LOJA_INTEIRA, externalId), `pedido ${externalId}`).toMatchObject({
        customer_external_id: null,
        contact_id: null,
        is_anonymized: true,
      });
    }
    const { rows } = await pool.query("select status from organizations where id = $1", [LOJA_INTEIRA]);
    expect(rows[0]?.status).toBe("redacted");
  });
});
