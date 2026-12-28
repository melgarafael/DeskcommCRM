/**
 * O PEDIDO LGPD DERIVADO DA NUVEMSHOP ESPERA UMA PESSOA NA ORGANIZAÇÃO ANTIGA (#6680).
 *
 * A loja foi reconectada na organização NOVA; a ANTIGA perdeu a loja e ainda
 * guarda pedidos do titular. O aviso `customers/redact` (ou `data_request`)
 * chega à NOVA, e o pedido derivado nasce na ANTIGA:
 *
 *  1. `received` com `attempts = 0`, contato vindo dos pedidos da PRÓPRIA
 *     ANTIGA, e sem sinal ao worker — nenhum efeito antes da aprovação;
 *  2. a ANTIGA pode recusá-lo (`/refuse`), e aprovar (`/approve`) é o que
 *     emite o sinal;
 *  3. da NOVA para a ANTIGA cruza só o id do cliente na loja: nem dado pessoal,
 *     nem o id do pedido de origem, nem o id da NOVA; e a NOVA não vê os ids
 *     dos derivados (contá-los diria quantas outras organizações guardam o
 *     cliente) — a correlação fica na auditoria da plataforma;
 *  4. organização que teve a loja mas não guarda pedido do cliente não recebe
 *     nada;
 *  5. falha ao criar o derivado deixa rastro na ANTIGA (auditoria + logger),
 *     sem derrubar o pedido da NOVA.
 *
 * Rotas, banco e baseline são os reais (Postgres efêmero do `pnpm test:db`);
 * o `pgComoSupabase` troca só o transporte. A auditoria é capturada em
 * memória, como nos outros invariantes de LGPD.
 */
import { createHmac, randomUUID } from "node:crypto";
import pg from "pg";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

const h = vi.hoisted(() => ({
  audit: [] as Array<{ action: string; organizationId?: string; resourceId?: string | null; metadata?: Record<string, unknown> }>,
  erros: [] as Array<[string, Record<string, unknown> | undefined]>,
  orgAtual: "",
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (a: (typeof h.audit)[number]) => {
    h.audit.push(a);
  }),
}));
vi.mock("@/lib/logger", () => ({
  logger: {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn((msg: string, ctx?: Record<string, unknown>) => {
      h.erros.push([msg, ctx]);
    }),
  },
}));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/email/roteador", () => ({ sendEmail: vi.fn(async () => ({ ok: true, id: "m1" })) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "u1", email: "ana@antiga.test", full_name: "Ana", idioma: "pt-BR" },
    org: { orgId: h.orgAtual, role: "admin" },
  })),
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
const baseAdapter = pgComoSupabase(pool);
// O ciphertext chega do `select` como Buffer (bytea); o RPC de decifragem o
// recebe como o Postgres espera — só transporte, a função é a real.
const database = {
  ...baseAdapter,
  rpc: async (nome: string, args: Record<string, unknown> = {}) => {
    if (nome !== "fn_decrypt_oauth") return baseAdapter.rpc(nome, args);
    try {
      const { rows } = await pool.query<{ valor: string | null }>(
        "select public.fn_decrypt_oauth($1) as valor",
        [args.ciphertext],
      );
      return { data: rows[0]?.valor ?? null, error: null };
    } catch (e) {
      return { data: null, error: { message: (e as Error).message } };
    }
  },
} as unknown as SupabaseClient;

import { POST as postCustomerRedact } from "@/app/api/v1/webhooks/nuvemshop/customer-redact/route";
import { POST as postCustomerDataRequest } from "@/app/api/v1/webhooks/nuvemshop/customer-data-request/route";
import { POST as recusar } from "@/app/api/v1/lgpd/requests/[id]/refuse/route";
import { POST as aprovar } from "@/app/api/v1/lgpd/requests/[id]/approve/route";

const NOVA = "67170000-0000-4000-8000-000000000001";
const ANTIGA = "67170000-0000-4000-8000-000000000002";
/** Também teve a LOJA, mas não guarda pedido de nenhum dos clientes do teste. */
const ANTIGA_SEM_PEDIDOS = "67170000-0000-4000-8000-000000000005";
/** Par do caso de falha: loja própria, para não tocar no par principal. */
const NOVA_F = "67170000-0000-4000-8000-000000000003";
const ANTIGA_F = "67170000-0000-4000-8000-000000000004";
const ORGS = [NOVA, ANTIGA, NOVA_F, ANTIGA_F, ANTIGA_SEM_PEDIDOS];

const CONTATO_ANTIGO = "67170000-1111-4000-8000-000000000001";
const LOJA = "671701";
const LOJA_F = "671702";
const SEGREDO = "segredo-webhook-nuvemshop-6717";
const CHAVE_MESTRA = "chave-de-teste-6717-com-pelo-menos-32-caracteres";

const TITULAR = {
  email: "titular6717@loja.test",
  phone: "+55 11 97777-6717",
  identification: "987.654.321-00",
};
const PII = [TITULAR.email, "97777", TITULAR.identification, "987.654"];

function assinado(rota: string, corpo: Record<string, unknown>): NextRequest {
  const raw = JSON.stringify(corpo);
  return new NextRequest(`http://localhost/api/v1/webhooks/nuvemshop/${rota}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-linkedstore-hmac-sha256": createHmac("sha256", SEGREDO).update(raw, "utf8").digest("hex"),
    },
    body: raw,
  });
}

async function avisoDeExclusao(loja: string, cliente: string): Promise<string> {
  const res = await postCustomerRedact(
    assinado("customer-redact", {
      store_id: loja,
      event_id: `evt-${randomUUID()}`,
      customer: { id: cliente, ...TITULAR },
      orders_to_redact: [9001],
    }),
  );
  expect(res.status).toBe(200);
  const { data } = (await res.json()) as { data: { request_id: string } };
  return data.request_id;
}

async function avisoDeDados(loja: string, cliente: string): Promise<string> {
  const res = await postCustomerDataRequest(
    assinado("customer-data-request", {
      store_id: loja,
      event_id: `evt-${randomUUID()}`,
      customer: { id: cliente, ...TITULAR },
      orders_requested: [9001],
    }),
  );
  expect(res.status).toBe(200);
  const { data } = (await res.json()) as { data: { request_id: string } };
  return data.request_id;
}

/** A ANTIGA guarda pedidos do titular, todos ligados ao mesmo contato. */
async function pedidosNaAntiga(org: string, cliente: string, contato: string | null): Promise<void> {
  for (const n of [1, 2]) {
    await pool.query(
      `insert into orders (organization_id, external_id, external_provider, customer_external_id,
                           contact_id, status, total_cents, ordered_at, payload)
       values ($1, $2, 'nuvemshop', $3, $4, 'paid', 9900, now(), $5::jsonb)`,
      [org, `${cliente}-${n}`, cliente, contato, JSON.stringify({ customer: { id: cliente } })],
    );
  }
}

async function derivadosNa(org: string, cliente: string) {
  const { rows } = await pool.query(
    `select id, request_type, status, attempts, contact_id, external_customer_id, request_payload
       from lgpd_requests where organization_id = $1 and external_customer_id = $2`,
    [org, cliente],
  );
  return rows as Array<{
    id: string;
    request_type: string;
    status: string;
    attempts: number;
    contact_id: string | null;
    external_customer_id: string | null;
    request_payload: Record<string, unknown>;
  }>;
}

async function eventosNa(org: string, pedidoId?: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from event_log
      where organization_id = $1 and event_type like 'lgpd.%'
        and ($2::uuid is null or entity_id = $2::uuid)`,
    [org, pedidoId ?? null],
  );
  return rows[0]?.n ?? 0;
}

async function pedidosIntactos(org: string, cliente: string, contato: string): Promise<void> {
  const { rows } = await pool.query(
    "select customer_external_id, contact_id from orders where organization_id = $1 and external_id like $2",
    [org, `${cliente}-%`],
  );
  expect(rows).toHaveLength(2);
  for (const r of rows) expect(r).toEqual({ customer_external_id: cliente, contact_id: contato });
  const { rows: contatos } = await pool.query("select name from contacts where id = $1", [contato]);
  expect(contatos[0]?.name).toBe("Titular da antiga");
}

beforeAll(async () => {
  await pool.query(
    `insert into private.app_secrets (name, value) values ('nuvemshop_oauth_key', $1)
     on conflict (name) do update set value = excluded.value`,
    [CHAVE_MESTRA],
  );
  const { rows } = await pool.query<{ s: Buffer }>("select public.fn_encrypt_oauth($1) as s", [SEGREDO]);
  const segredo = rows[0]!.s;

  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     select o, 'org-6717-' || o, 'Org 6717', 'Org 6717' from unnest($1::uuid[]) o`,
    [ORGS],
  );
  for (const [org, loja] of [[NOVA, LOJA], [NOVA_F, LOJA_F]] as const) {
    await pool.query(
      `insert into tenant_integrations
         (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted, status, store_metadata)
       values ($1, 'nuvemshop', $2, $2, 'healthy', $3::jsonb)`,
      [org, segredo, JSON.stringify({ store_id: loja })],
    );
  }
  // A liberação da loja, registrada na organização que a perdeu (como o callback grava).
  for (const [org, loja] of [[ANTIGA, LOJA], [ANTIGA_F, LOJA_F], [ANTIGA_SEM_PEDIDOS, LOJA]] as const) {
    await pool.query(
      `insert into api_audit_log (organization_id, action, resource_type, metadata, bypassed_rls, created_at)
       values ($1, 'nuvemshop.store_released_to_other_org', 'tenant_integration', $2::jsonb, true, now() - interval '30 days')`,
      [org, JSON.stringify({ store_id: loja })],
    );
  }
  await pool.query(
    `insert into contacts (id, organization_id, name, display_name)
     values ($1, $2, 'Titular da antiga', 'Titular da antiga')`,
    [CONTATO_ANTIGO, ANTIGA],
  );
});

beforeEach(() => {
  h.audit.length = 0;
  h.erros.length = 0;
  h.orgAtual = ANTIGA;
});

afterAll(async () => {
  await pool.query("drop trigger if exists teste_6717_falha on public.lgpd_requests");
  await pool.query("drop function if exists public.teste_6717_falha()");
  await pool.query("delete from event_log where organization_id = any($1)", [ORGS]);
  await pool.query("delete from idempotency_keys where organization_id = any($1)", [ORGS]);
  await pool.query("delete from lgpd_requests where organization_id = any($1)", [ORGS]);
  await pool.query("delete from webhook_events_log where organization_id = any($1)", [ORGS]);
  await pool.query("delete from orders where organization_id = any($1)", [ORGS]);
  await pool.query("delete from contacts where organization_id = any($1)", [ORGS]);
  await pool.query("delete from tenant_integrations where organization_id = any($1)", [ORGS]);
  await pool.end();
});

describe("pedido LGPD derivado da Nuvemshop na organização que teve a loja (#6680)", () => {
  it("⭐ exclusão: nasce received/0 na ANTIGA, com o contato dela, e nada acontece antes de uma pessoa decidir", async () => {
    const cliente = "c-redact";
    await pedidosNaAntiga(ANTIGA, cliente, CONTATO_ANTIGO);

    const origem = await avisoDeExclusao(LOJA, cliente);

    const derivados = await derivadosNa(ANTIGA, cliente);
    expect(derivados).toHaveLength(1);
    expect(derivados[0]).toMatchObject({
      request_type: "redact",
      status: "received",
      attempts: 0,
      contact_id: CONTATO_ANTIGO,
      external_customer_id: cliente,
    });
    // Teve a loja, mas não guarda pedido deste cliente: não recebe nada.
    expect(await derivadosNa(ANTIGA_SEM_PEDIDOS, cliente)).toEqual([]);
    const { rows: ponteirosSemPedido } = await pool.query(
      "select 1 from webhook_events_log where organization_id = $1",
      [ANTIGA_SEM_PEDIDOS],
    );
    expect(ponteirosSemPedido).toEqual([]);
    // A NOVA sinalizou o worker dela; a ANTIGA, nada.
    expect(await eventosNa(NOVA, origem)).toBe(1);
    expect(await eventosNa(ANTIGA, derivados[0]!.id)).toBe(0);
    await pedidosIntactos(ANTIGA, cliente, CONTATO_ANTIGO);
  });

  it("⭐ da NOVA para a ANTIGA cruza só o id do cliente: sem dado pessoal, sem o id do pedido de origem, sem o id da NOVA", async () => {
    const cliente = "c-minimo";
    await pedidosNaAntiga(ANTIGA, cliente, CONTATO_ANTIGO);

    const origem = await avisoDeExclusao(LOJA, cliente);

    const [derivado] = await derivadosNa(ANTIGA, cliente);
    expect(derivado!.request_payload).toEqual({ customer: { id: cliente } });

    const { rows: ponteiros } = await pool.query(
      `select headers, raw_body, payload_parsed, external_id from webhook_events_log
        where organization_id = $1 and external_id like '%:derivado'`,
      [ANTIGA],
    );
    const ponteiro = ponteiros.find((p) => JSON.stringify(p.payload_parsed).includes(cliente));
    expect(ponteiro).toBeDefined();
    expect(ponteiro!.headers).toEqual({});
    expect(ponteiro!.payload_parsed).toEqual({ customer: { id: cliente } });

    const auditoriaDaAntiga = h.audit.filter((a) => a.organizationId === ANTIGA);
    expect(auditoriaDaAntiga.map((a) => a.action)).toEqual(["lgpd.redact_received"]);

    const tudoQueChegouNaAntiga = JSON.stringify([derivado, ponteiro, auditoriaDaAntiga]);
    for (const proibido of [...PII, origem, NOVA]) {
      expect(tudoQueChegouNaAntiga).not.toContain(proibido);
    }

    // A NOVA não vê os ids dos derivados: a correlação fica na plataforma.
    const auditoriaDaNova = h.audit.filter((a) => a.organizationId === NOVA);
    expect(auditoriaDaNova.map((a) => a.action)).toContain("lgpd.redact_received");
    expect(JSON.stringify(auditoriaDaNova)).not.toContain(derivado!.id);
    const correlacao = h.audit.find((a) => a.action === "lgpd.derived_requests_created");
    expect(correlacao).toMatchObject({
      resourceId: origem,
      metadata: expect.objectContaining({ pedidos_derivados: [derivado!.id] }),
    });
    expect(correlacao!.organizationId ?? null).toBeNull();
  });

  it("⭐ a ANTIGA recusa o derivado: refused, e nenhum efeito acontece nela", async () => {
    const cliente = "c-recusa";
    await pedidosNaAntiga(ANTIGA, cliente, CONTATO_ANTIGO);
    await avisoDeExclusao(LOJA, cliente);
    const [derivado] = await derivadosNa(ANTIGA, cliente);

    h.orgAtual = ANTIGA;
    const res = await recusar(
      new NextRequest(`http://localhost/api/v1/lgpd/requests/${derivado!.id}/refuse`, {
        method: "POST",
        body: JSON.stringify({ refused_reason: "Não é cliente desta empresa: a loja foi para outra conta." }),
      }),
      { params: Promise.resolve({ id: derivado!.id }) },
    );
    expect(res.status).toBe(200);

    const [depois] = await derivadosNa(ANTIGA, cliente);
    expect(depois!.status).toBe("refused");
    expect(await eventosNa(ANTIGA, derivado!.id)).toBe(0);
    await pedidosIntactos(ANTIGA, cliente, CONTATO_ANTIGO);
  });

  it("aprovar na ANTIGA é o que emite o sinal, com o contato dela", async () => {
    const cliente = "c-aprova";
    await pedidosNaAntiga(ANTIGA, cliente, CONTATO_ANTIGO);
    await avisoDeExclusao(LOJA, cliente);
    const [derivado] = await derivadosNa(ANTIGA, cliente);
    expect(await eventosNa(ANTIGA, derivado!.id)).toBe(0);

    h.orgAtual = ANTIGA;
    const res = await aprovar(
      new NextRequest(`http://localhost/api/v1/lgpd/requests/${derivado!.id}/approve`, {
        method: "POST",
        headers: { "Idempotency-Key": randomUUID() },
        body: JSON.stringify({ approved_reason: "Conferido: o titular é nosso cliente." }),
      }),
      { params: Promise.resolve({ id: derivado!.id }) },
    );
    expect(res.status).toBe(200);

    const { rows } = await pool.query(
      "select payload from event_log where organization_id = $1 and entity_id = $2 and event_type = 'lgpd.redact_received'",
      [ANTIGA, derivado!.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ contact_id: CONTATO_ANTIGO, manually_approved: true });
  });

  it("pedido de dados: também nasce received/0 na ANTIGA, com o contato dela e sem sinal", async () => {
    const cliente = "c-dados";
    await pedidosNaAntiga(ANTIGA, cliente, CONTATO_ANTIGO);
    await avisoDeDados(LOJA, cliente);

    const derivados = await derivadosNa(ANTIGA, cliente);
    expect(derivados).toHaveLength(1);
    expect(derivados[0]).toMatchObject({
      request_type: "data_request",
      status: "received",
      attempts: 0,
      contact_id: CONTATO_ANTIGO,
    });
    expect(derivados[0]!.request_payload).toEqual({ customer: { id: cliente } });
    expect(await eventosNa(ANTIGA, derivados[0]!.id)).toBe(0);
    expect(await derivadosNa(ANTIGA_SEM_PEDIDOS, cliente)).toEqual([]);
    expect(JSON.stringify(h.audit.filter((a) => a.organizationId === NOVA))).not.toContain(derivados[0]!.id);
  });

  it("falha ao criar o derivado deixa rastro na ANTIGA e não derruba o pedido da NOVA", async () => {
    const cliente = "c-falha";
    await pedidosNaAntiga(ANTIGA_F, cliente, null);
    await pool.query(
      `create or replace function public.teste_6717_falha() returns trigger language plpgsql as $$
       begin raise exception 'falha plantada 6717'; end $$`,
    );
    await pool.query(
      `create trigger teste_6717_falha before insert on public.lgpd_requests for each row
       when (new.organization_id = '${ANTIGA_F}'::uuid) execute function public.teste_6717_falha()`,
    );

    const origem = await avisoDeExclusao(LOJA_F, cliente);
    await pool.query("drop trigger if exists teste_6717_falha on public.lgpd_requests");

    expect(await derivadosNa(NOVA_F, cliente)).toEqual([expect.objectContaining({ id: origem })]);
    expect(await derivadosNa(ANTIGA_F, cliente)).toEqual([]);
    expect(h.audit).toContainEqual(
      expect.objectContaining({
        action: "lgpd.derived_request_failed",
        organizationId: ANTIGA_F,
        metadata: expect.objectContaining({ external_customer_id: cliente, motivo: "lgpd_request_create_failed" }),
      }),
    );
    expect(h.erros.some(([, ctx]) => ctx?.organization_id === ANTIGA_F)).toBe(true);
    const { rows } = await pool.query(
      "select status from webhook_events_log where organization_id = $1 and external_id like '%:derivado'",
      [ANTIGA_F],
    );
    expect(rows.map((r) => r.status)).toEqual(["error"]);
  });
});
