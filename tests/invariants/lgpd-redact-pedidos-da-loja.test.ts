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
// Com os limites do PostgREST: busca sem lote seria cortada ou recusada aqui como lá.
const database = pgComoSupabase(pool, { maxLinhas: 1000, maxItensNoIn: 500 });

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
const PEDIDO_GRANDE = "0a7d0000-2222-4000-8000-000000000005";
const LOJA_QUEBRADA = "0a7d0000-0000-4000-8000-000000000004";
const LOJA_CONTATO_QUEBRADO = "0a7d0000-0000-4000-8000-000000000005";
const CONTATO_QUEBRADO = "0a7d0000-1111-4000-8000-000000000005";
const PEDIDO_DO_CONTATO_QUEBRADO = "0a7d0000-2222-4000-8000-000000000007";
const PEDIDO_DA_QUEBRADA = "0a7d0000-2222-4000-8000-000000000006";
/** Ids listados pela loja no redact grande: acima de um `.in()` só. */
const LISTADOS_GRANDE = Array.from({ length: 600 }, (_, i) => 50001 + i);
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
     values ($1, $2, 'Loja', 'Loja'), ($3, $4, 'Vizinha', 'Vizinha'), ($5, $6, 'Inteira', 'Inteira'),
            ($7, $8, 'Quebrada', 'Quebrada'), ($9, $10, 'Contato quebrado', 'Contato quebrado')`,
    [ORG, `loja-${ORG}`, VIZINHA, `vizinha-${VIZINHA}`, LOJA_INTEIRA, `inteira-${LOJA_INTEIRA}`,
      LOJA_QUEBRADA, `quebrada-${LOJA_QUEBRADA}`, LOJA_CONTATO_QUEBRADO, `contato-quebrado-${LOJA_CONTATO_QUEBRADO}`],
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
  // Mais lotes do que os três filtros de pedidos cobrem com um lote cada (350 > 3 × 100), e 250 contatos.
  await pool.query(
    `insert into orders (organization_id, external_id, external_provider, customer_external_id,
                         status, total_cents, ordered_at, payload)
     select $1::uuid, 'lote-' || g, 'nuvemshop', 'cliente-' || g, 'paid', 100, now(), '{}'::jsonb
       from generate_series(1, 350) g`,
    [LOJA_INTEIRA],
  );
  await pool.query(
    `insert into contacts (organization_id, name, display_name)
     select $1::uuid, 'Contato ' || g, 'Contato ' || g from generate_series(1, 249) g`,
    [LOJA_INTEIRA],
  );
  // Loja cuja exclusão falha num lote de pedidos.
  // Loja cuja exclusão falha num contato.
  await pool.query(
    `insert into contacts(id, organization_id, name, display_name) values ($1, $2, 'Quebrado', 'Quebrado')`,
    [CONTATO_QUEBRADO, LOJA_CONTATO_QUEBRADO],
  );
  await pedidoLgpd(PEDIDO_DO_CONTATO_QUEBRADO, null, "0", [], LOJA_CONTATO_QUEBRADO, "store_redact", "tenant");
  await pedidoDaLoja(LOJA_QUEBRADA, "q1", "77", null);
  await pedidoDaLoja(LOJA_QUEBRADA, "quebra", "77", null);
  await pedidoLgpd(PEDIDO_DA_QUEBRADA, null, "0", [], LOJA_QUEBRADA, "store_redact", "tenant");
  // Titular 777: mais pedidos do que uma resposta do PostgREST traz, e uma
  // lista da loja maior do que um `.in()` aguenta.
  await pool.query(
    `insert into orders (organization_id, external_id, external_provider, customer_external_id,
                         status, total_cents, ordered_at, payload)
     select $1::uuid, 'g-' || g, 'nuvemshop', '777', 'paid', 100, now(), '{}'::jsonb
       from generate_series(1, 1001) g
     union all
     select $1::uuid, g::text, 'nuvemshop', null, 'paid', 100, now(), '{}'::jsonb
       from generate_series(50001, 50600) g`,
    [ORG],
  );
  await pedidoLgpd(PEDIDO_GRANDE, null, "777", LISTADOS_GRANDE);
  // Outras plataformas com o mesmo id de cliente: não são da Nuvemshop.
  await pool.query(
    `insert into orders (organization_id, external_id, external_provider, customer_external_id,
                         status, total_cents, ordered_at, payload)
     values ($1, 'sh-1', 'shopify', '456', 'paid', 100, now(), '{}'::jsonb),
            ($1, 'vt-1', 'vtex', '456', 'paid', 100, now(), '{}'::jsonb)`,
    [ORG],
  );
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
  // A loja inteira só alcança quem já existia quando o pedido chegou (RECEBIDO).
  await pool.query("update contacts set created_at = $2::timestamptz - interval '1 day' where organization_id = any($1)", [
    [LOJA_INTEIRA, LOJA_CONTATO_QUEBRADO],
    RECEBIDO,
  ]);
});

afterAll(async () => {
  const orgs = [ORG, VIZINHA, LOJA_INTEIRA, LOJA_QUEBRADA, LOJA_CONTATO_QUEBRADO];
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

  it("muitos pedidos: mais de uma resposta do PostgREST e lista maior que um `.in()`", async () => {
    await processLgpdRedact(evento(PEDIDO_GRANDE));

    const { rows } = await pool.query(
      `select count(*)::int as n from orders
        where organization_id = $1 and (customer_external_id = '777' or (external_id = any($2) and not is_anonymized))`,
      [ORG, LISTADOS_GRANDE.map(String)],
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("controles: outro cliente, outra organização e outras plataformas ficam intactos", async () => {
    expect(await pedido(ORG, "999")).toMatchObject({ customer_external_id: "888", is_anonymized: false });
    expect(await pedido(VIZINHA, "3415")).toMatchObject({ customer_external_id: "456", is_anonymized: false });
    expect(await pedido(ORG, "sh-1")).toMatchObject({ customer_external_id: "456", is_anonymized: false });
    expect(await pedido(ORG, "vt-1")).toMatchObject({ customer_external_id: "456", is_anonymized: false });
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

  it("mais de um lote: os 353 pedidos e os 250 contatos são limpos", async () => {
    const { rows } = await pool.query(
      `select
         (select count(*)::int from orders where organization_id = $1
            and (customer_external_id is not null or contact_id is not null or not is_anonymized)) as pedidos,
         (select count(*)::int from contacts where organization_id = $1 and not is_anonymized) as contatos,
         (select count(*)::int from contacts where organization_id = $1) as total`,
      [LOJA_INTEIRA],
    );
    expect(rows[0]).toEqual({ pedidos: 0, contatos: 0, total: 250 });
  });

  it("erro num lote de pedidos: o pedido de LGPD fica em revisão e a organização não vira 'redacted'", async () => {
    await pool.query(`
      create function public.teste_quebra_pedido() returns trigger language plpgsql as $$
      begin raise exception 'lote quebrado de proposito'; end $$`);
    await pool.query(
      `create trigger teste_quebra_pedido before update on public.orders for each row
       when (old.organization_id = '${LOJA_QUEBRADA}'::uuid and old.external_id = 'quebra')
       execute function public.teste_quebra_pedido()`,
    );
    try {
      const r = await processLgpdRedact(evento(PEDIDO_DA_QUEBRADA, LOJA_QUEBRADA, "tenant"));
      expect(r.detail).toBe("partial_failure");
    } finally {
      await pool.query("drop trigger teste_quebra_pedido on public.orders");
      await pool.query("drop function public.teste_quebra_pedido()");
    }

    const { rows } = await pool.query(
      `select (select status from lgpd_requests where id = $2) as pedido,
              (select status from organizations where id = $1) as organizacao`,
      [LOJA_QUEBRADA, PEDIDO_DA_QUEBRADA],
    );
    expect(rows[0]?.pedido).toBe("pending_review");
    expect(rows[0]?.organizacao).not.toBe("redacted");
  });

  it("erro num contato: o pedido de LGPD fica em revisão e a organização não vira 'redacted'", async () => {
    await pool.query(`
      create function public.teste_quebra_contato() returns trigger language plpgsql as $$
      begin raise exception 'contato quebrado de proposito'; end $$`);
    await pool.query(
      `create trigger teste_quebra_contato before update on public.contacts for each row
       when (old.id = '${CONTATO_QUEBRADO}'::uuid)
       execute function public.teste_quebra_contato()`,
    );
    try {
      const r = await processLgpdRedact(evento(PEDIDO_DO_CONTATO_QUEBRADO, LOJA_CONTATO_QUEBRADO, "tenant"));
      expect(r.detail).toBe("partial_failure");
    } finally {
      await pool.query("drop trigger teste_quebra_contato on public.contacts");
      await pool.query("drop function public.teste_quebra_contato()");
    }

    const { rows } = await pool.query(
      `select (select status from lgpd_requests where id = $2) as pedido,
              (select status from organizations where id = $1) as organizacao,
              (select is_anonymized from contacts where id = $3) as anonimizado`,
      [LOJA_CONTATO_QUEBRADO, PEDIDO_DO_CONTATO_QUEBRADO, CONTATO_QUEBRADO],
    );
    expect(rows[0]).toMatchObject({ pedido: "pending_review", anonimizado: false });
    expect(rows[0]?.organizacao).not.toBe("redacted");
  });
});
