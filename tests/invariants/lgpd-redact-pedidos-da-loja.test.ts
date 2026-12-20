/**
 * O `customers/redact` da Nuvemshop alcança os pedidos do titular que a loja
 * lista e os gravados com o id dele, inclusive os que não têm `contact_id`. O
 * `store/redact` apaga o que veio da loja (pedidos da Nuvemshop e a credencial
 * da integração) e deixa contatos, pedidos de outras lojas e a organização
 * (doc 564).
 *
 * O worker, a cascata e o banco são os reais (baseline efêmero); o
 * `pgComoSupabase` troca só o transporte. O `request_payload` tem a forma que a
 * rota `customer-redact` grava a partir do corpo documentado pela Nuvemshop
 * (resources/webhook, "Required Webhooks": `orders_to_redact`).
 */
import type * as ModuloDaLoja from "@/lib/nuvemshop/loja-em-varias-empresas";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/email/roteador", () => ({ sendEmail: vi.fn(async () => ({ ok: true, id: "m1" })) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
// O app foi desinstalado da loja: a Nuvemshop responderia 401 ao `GET /store`
// com o token daqui. O caso da instalação ainda viva tem teste próprio
// (`nuvemshop-loja-reinstalada-em-outra-org`).
vi.mock("@/lib/nuvemshop/loja-em-varias-empresas", async (original) => ({
  ...(await original<typeof ModuloDaLoja>()),
  situacaoDaInstalacao: async () => "revogada" as const,
}));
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
const LOJA_INTEGRACAO_QUEBRADA = "0a7d0000-0000-4000-8000-000000000005";
const PEDIDO_DA_INTEGRACAO_QUEBRADA = "0a7d0000-2222-4000-8000-000000000007";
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

const STORE_INTEIRA = "store-inteira-1";
const STORE_INTEGRACAO_QUEBRADA = "store-integracao-quebrada-1";

/** A conexão com a loja, conectada um dia antes de o pedido de exclusão chegar. */
async function integracaoNuvemshop(org: string, storeId: string): Promise<void> {
  await pool.query(
    `insert into tenant_integrations (organization_id, provider, oauth_access_token_encrypted,
       oauth_refresh_token_encrypted, status, store_metadata, webhook_secret_encrypted, last_sync_at)
     values ($1, 'nuvemshop', '\\xdeadbeef'::bytea, '\\xbeef'::bytea, 'healthy',
             jsonb_build_object('store_id', $2::text), '\\x5ec7e7'::bytea, $3::timestamptz - interval '1 day')`,
    [org, storeId, RECEBIDO],
  );
}

type Integracao = { status: string; token: string; renovacao: string | null; segredo: string; store_id: string };
async function integracao(org: string): Promise<Integracao> {
  const { rows } = await pool.query(
    `select status, encode(oauth_access_token_encrypted, 'hex') as token,
            encode(oauth_refresh_token_encrypted, 'hex') as renovacao,
            encode(webhook_secret_encrypted, 'hex') as segredo, store_metadata->>'store_id' as store_id
       from tenant_integrations where organization_id = $1 and provider = 'nuvemshop'`,
    [org],
  );
  return rows[0] as Integracao;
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
            ($7, $8, 'Quebrada', 'Quebrada'), ($9, $10, 'Integração quebrada', 'Integração quebrada')`,
    [ORG, `loja-${ORG}`, VIZINHA, `vizinha-${VIZINHA}`, LOJA_INTEIRA, `inteira-${LOJA_INTEIRA}`,
      LOJA_QUEBRADA, `quebrada-${LOJA_QUEBRADA}`, LOJA_INTEGRACAO_QUEBRADA, `integracao-quebrada-${LOJA_INTEGRACAO_QUEBRADA}`],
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
  await pool.query("update lgpd_requests set request_payload = request_payload || $2::jsonb where id = $1", [
    PEDIDO_DA_LOJA,
    JSON.stringify({ store_id: STORE_INTEIRA }),
  ]);
  await integracaoNuvemshop(LOJA_INTEIRA, STORE_INTEIRA);
  await integracaoNuvemshop(LOJA_INTEGRACAO_QUEBRADA, STORE_INTEGRACAO_QUEBRADA);
  // A mesma organização vende também pela Yampi, e o pedido de lá está ligado ao contato.
  await pool.query(
    `insert into orders (organization_id, external_id, external_provider, customer_external_id,
                         contact_id, status, total_cents, ordered_at, payload)
     values ($1, 'y-1', 'yampi', '11', $2, 'paid', 100, now(), '{"customer":{"id":11}}'::jsonb)`,
    [LOJA_INTEIRA, CONTATO_DA_LOJA],
  );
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
  // Loja cuja exclusão falha ao desconectar a integração.
  await pedidoDaLoja(LOJA_INTEGRACAO_QUEBRADA, "iq1", "88", null);
  await pedidoLgpd(PEDIDO_DA_INTEGRACAO_QUEBRADA, null, "0", [], LOJA_INTEGRACAO_QUEBRADA, "store_redact", "tenant");
  await pool.query("update lgpd_requests set request_payload = request_payload || $2::jsonb where id = $1", [
    PEDIDO_DA_INTEGRACAO_QUEBRADA,
    JSON.stringify({ store_id: STORE_INTEGRACAO_QUEBRADA }),
  ]);
  // Loja cuja exclusão falha num lote de pedidos.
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
  // O store/redact alcança só os pedidos que já existiam quando o pedido chegou (RECEBIDO).
  await pool.query("update orders set created_at = $2::timestamptz - interval '1 day' where organization_id = any($1)", [
    [LOJA_INTEIRA, LOJA_QUEBRADA, LOJA_INTEGRACAO_QUEBRADA],
    RECEBIDO,
  ]);
  // A loja reinstalada depois do pedido: este pedido é da instalação nova.
  await pedidoDaLoja(LOJA_INTEIRA, "depois", "12", null);
  await pool.query(
    "update orders set created_at = $2::timestamptz + interval '1 day' where organization_id = $1 and external_id = 'depois'",
    [LOJA_INTEIRA, RECEBIDO],
  );
});

afterAll(async () => {
  const orgs = [ORG, VIZINHA, LOJA_INTEIRA, LOJA_QUEBRADA, LOJA_INTEGRACAO_QUEBRADA];
  await pool.query("delete from orders where organization_id = any($1)", [orgs]);
  await pool.query("delete from tenant_integrations where organization_id = any($1)", [orgs]);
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

describe("store/redact: o que veio da loja, e só isso", () => {
  it("os pedidos da Nuvemshop perdem o vínculo, a credencial sai e a organização segue 'active'", async () => {
    const r = await processLgpdRedact(evento(PEDIDO_DA_LOJA, LOJA_INTEIRA, "tenant"));
    expect(r.detail).toBe("tenant_completed");

    for (const externalId of ["1", "2", "3"]) {
      expect(await pedido(LOJA_INTEIRA, externalId), `pedido ${externalId}`).toMatchObject({
        customer_external_id: null,
        contact_id: null,
        is_anonymized: true,
      });
    }
    const { rows } = await pool.query(
      "select status, redacted_at from organizations where id = $1",
      [LOJA_INTEIRA],
    );
    expect(rows[0]).toEqual({ status: "active", redacted_at: null });
  });

  it("a integração fica desconectada e sem token; o segredo do webhook e o store_id ficam para a reentrega", async () => {
    expect(await integracao(LOJA_INTEIRA)).toEqual({
      status: "disconnected",
      token: "",
      renovacao: null,
      segredo: "5ec7e7",
      store_id: STORE_INTEIRA,
    });
  });

  it("mais de um lote: os 353 pedidos da loja são limpos e nenhum contato é tocado", async () => {
    const { rows } = await pool.query(
      `select
         (select count(*)::int from orders where organization_id = $1 and external_provider = 'nuvemshop'
            and external_id <> 'depois'
            and (customer_external_id is not null or contact_id is not null or not is_anonymized)) as pedidos,
         (select count(*)::int from contacts where organization_id = $1 and not is_anonymized) as contatos,
         (select count(*)::int from contacts where organization_id = $1) as total`,
      [LOJA_INTEIRA],
    );
    expect(rows[0]).toEqual({ pedidos: 0, contatos: 250, total: 250 });
  });

  it("o pedido da Yampi segue ligado ao contato, e o da loja reinstalada depois do pedido também fica", async () => {
    expect(await pedido(LOJA_INTEIRA, "y-1")).toMatchObject({
      customer_external_id: "11",
      contact_id: CONTATO_DA_LOJA,
      is_anonymized: false,
    });
    expect(await pedido(LOJA_INTEIRA, "depois")).toMatchObject({ customer_external_id: "12", is_anonymized: false });
  });

  it("o pedido de LGPD fecha com a evidência do que foi apagado e do que não foi", async () => {
    const { rows } = await pool.query("select status, result, cascaded_to from lgpd_requests where id = $1", [
      PEDIDO_DA_LOJA,
    ]);
    expect(rows[0]).toMatchObject({
      status: "completed",
      result: {
        scope: "tenant",
        orders_unlinked: 353,
        integration_disconnected: true,
        contacts_redacted: 0,
        organization_status: "active",
      },
      cascaded_to: { orders: 353 },
    });
  });

  it("erro num lote de pedidos: o pedido de LGPD fica em revisão e a organização segue 'active'", async () => {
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
    expect(rows[0]).toEqual({ pedido: "pending_review", organizacao: "active" });
  });

  it("erro ao desconectar a integração: o pedido de LGPD fica em revisão, e os pedidos da loja saem assim mesmo", async () => {
    await pool.query(`
      create function public.teste_quebra_integracao() returns trigger language plpgsql as $$
      begin raise exception 'integracao quebrada de proposito'; end $$`);
    await pool.query(
      `create trigger teste_quebra_integracao before update on public.tenant_integrations for each row
       when (old.organization_id = '${LOJA_INTEGRACAO_QUEBRADA}'::uuid)
       execute function public.teste_quebra_integracao()`,
    );
    try {
      const r = await processLgpdRedact(evento(PEDIDO_DA_INTEGRACAO_QUEBRADA, LOJA_INTEGRACAO_QUEBRADA, "tenant"));
      expect(r.detail).toBe("partial_failure");
    } finally {
      await pool.query("drop trigger teste_quebra_integracao on public.tenant_integrations");
      await pool.query("drop function public.teste_quebra_integracao()");
    }

    const { rows } = await pool.query(
      `select (select status from lgpd_requests where id = $2) as pedido,
              (select error_message from lgpd_requests where id = $2) as motivo,
              (select status from organizations where id = $1) as organizacao`,
      [LOJA_INTEGRACAO_QUEBRADA, PEDIDO_DA_INTEGRACAO_QUEBRADA],
    );
    expect(rows[0]).toEqual({ pedido: "pending_review", motivo: "partial_failure", organizacao: "active" });
    expect((await integracao(LOJA_INTEGRACAO_QUEBRADA)).token).toBe("deadbeef");
    expect(await pedido(LOJA_INTEGRACAO_QUEBRADA, "iq1")).toMatchObject({ is_anonymized: true });
  });
});
