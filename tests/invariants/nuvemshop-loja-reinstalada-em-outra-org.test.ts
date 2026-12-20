/**
 * A MESMA LOJA DA NUVEMSHOP REINSTALADA EM OUTRA ORGANIZAÇÃO (revisão do #6664).
 *
 * Os webhooks acham a organização pelo número da loja com `.maybeSingle()`, e o
 * `store_id` da Nuvemshop não tem índice único entre organizações. A linha
 * desconectada que ficava na organização antiga fazia o número casar com duas
 * linhas, e TODO aviso da loja respondia 404 (ou 200 `tenant_not_found`): o
 * `customers/redact` se perdia junto.
 *
 * O teste roda o CALLBACK e as ROTAS de verdade contra o Postgres do
 * `pnpm test:db` (só o transporte do Supabase é trocado por `pgComoSupabase`;
 * a troca de código com a Nuvemshop, o registro de webhooks, o `state` e a
 * marca são dublês). Mede:
 *  - reinstalação: a linha desconectada da organização antiga perde o número, e
 *    o `customers/redact` e os avisos de pedido passam a cair na nova;
 *  - duas CONECTADAS: o callback não escolhe uma, e as rotas respondem 409
 *    auditado em vez de 404 calado;
 *  - o 409 só sai para quem assina: sem assinatura, 401 e nada na auditoria.
 */
import { createHmac, randomUUID } from "node:crypto";
import pg from "pg";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type * as ModuloOauth from "@/lib/nuvemshop/oauth";
import { pgComoSupabase } from "../pg-como-supabase";

const h = vi.hoisted(() => ({
  auditoria: vi.fn(async () => undefined),
  orgDoState: "",
  usuario: "",
  lojaDaTroca: "",
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/audit", () => ({ audit: h.auditoria }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/email/roteador", () => ({ sendEmail: vi.fn(async () => ({ ok: true, id: "m1" })) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "http://localhost:3000" } }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "Teste" }) }));
vi.mock("@/lib/impersonate/support", () => ({ supportCallbackWriteAllowed: async () => true }));
vi.mock("@/lib/nuvemshop/state", () => ({
  verifyState: () => ({
    orgId: h.orgDoState,
    userId: h.usuario,
    authSessionId: "sessao-teste",
    nonce: randomUUID(),
    expMs: Date.now() + 60_000,
  }),
}));
vi.mock("@/lib/nuvemshop/oauth", async (original) => ({
  ...(await original<typeof ModuloOauth>()),
  exchangeCodeForToken: async () => ({
    ok: true,
    accessToken: "token-de-acesso",
    scope: "read_orders",
    storeId: h.lojaDaTroca,
  }),
}));
vi.mock("@/lib/nuvemshop/api-client", () => ({
  NuvemshopApiClient: class {
    async createWebhook() {
      return { id: 1 };
    }
  },
}));

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});
const baseAdapter = pgComoSupabase(pool);
// Mesmo transporte do `lgpd-webhook-nuvemshop-idempotente`: o ciphertext chega
// do `select` como Buffer, e a decifragem recebe o bytea como o Postgres espera.
// A cifragem devolve o bytea no texto `\x…`, que é o que o PostgREST entrega ao
// callback; um Buffer cru seria gravado como JSON pelo adaptador.
const database = {
  ...baseAdapter,
  rpc: async (nome: string, args: Record<string, unknown> = {}) => {
    if (nome === "fn_encrypt_oauth") {
      const { rows } = await pool.query<{ valor: Buffer }>(
        "select public.fn_encrypt_oauth($1) as valor",
        [args.plaintext],
      );
      return { data: `\\x${rows[0]!.valor.toString("hex")}`, error: null };
    }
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

import { GET as callback } from "@/app/api/v1/integrations/nuvemshop/callback/route";
import { POST as postEvento } from "@/app/api/v1/webhooks/nuvemshop/[event]/route";
import { POST as postCustomerRedact } from "@/app/api/v1/webhooks/nuvemshop/customer-redact/route";

const ORG_ANTIGA = "06664a00-0000-4000-8000-000000000001";
const ORG_NOVA = "06664a00-0000-4000-8000-000000000002";
const ORG_C = "06664a00-0000-4000-8000-000000000003";
const ORG_D = "06664a00-0000-4000-8000-000000000004";
const USUARIO = "06664a00-0000-4000-8000-0000000000aa";

const LOJA_REINSTALADA = "66641";
const LOJA_EM_DUAS = "66642";

const CHAVE_MESTRA = "chave-de-teste-6664-com-pelo-menos-32-caracteres";
const SEGREDO_DO_APP = "segredo-do-app-nuvemshop-6664";

let segredoCifrado: Buffer;

function assinado(rota: string, corpo: Record<string, unknown>, assinar = true): NextRequest {
  const raw = JSON.stringify(corpo);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (assinar) {
    headers["x-linkedstore-hmac-sha256"] = createHmac("sha256", SEGREDO_DO_APP)
      .update(raw, "utf8")
      .digest("hex");
  }
  return new NextRequest(`http://localhost/api/v1/webhooks/nuvemshop/${rota}`, {
    method: "POST",
    headers,
    body: raw,
  });
}

async function conectarPeloCallback(org: string, loja: string): Promise<number> {
  h.orgDoState = org;
  h.lojaDaTroca = loja;
  const res = await callback(
    new NextRequest("http://localhost/api/v1/integrations/nuvemshop/callback?code=c&state=s"),
  );
  return res.status;
}

async function lojaDa(org: string): Promise<{ status: string; store_metadata: Record<string, unknown> }> {
  const { rows } = await pool.query(
    `select status, store_metadata from public.tenant_integrations
      where organization_id = $1 and provider = 'nuvemshop'`,
    [org],
  );
  return rows[0];
}

async function pedidosLgpd(org: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "select count(*)::int as n from public.lgpd_requests where organization_id = $1",
    [org],
  );
  return rows[0]?.n ?? 0;
}

async function avisos(org: string, evento: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from public.webhook_events_log
      where organization_id = $1 and provider = 'nuvemshop' and event_type = $2`,
    [org, evento],
  );
  return rows[0]?.n ?? 0;
}

async function inserirIntegracao(org: string, loja: string, status: string): Promise<void> {
  await pool.query(
    `insert into public.tenant_integrations
       (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted, status, store_metadata)
     values ($1, 'nuvemshop', $2, $2, $3, $4::jsonb)`,
    [org, segredoCifrado, status, JSON.stringify({ store_id: loja })],
  );
}

beforeAll(async () => {
  process.env.NUVEMSHOP_APP_ID = "6664";
  process.env.NUVEMSHOP_CLIENT_ID = "6664";
  process.env.NUVEMSHOP_CLIENT_SECRET = SEGREDO_DO_APP;
  h.usuario = USUARIO;

  await pool.query(
    `insert into private.app_secrets (name, value)
     values ('nuvemshop_oauth_key', $1)
     on conflict (name) do update set value = excluded.value`,
    [CHAVE_MESTRA],
  );
  const cifrado = await pool.query<{ segredo: Buffer }>(
    "select public.fn_encrypt_oauth($1) as segredo",
    [SEGREDO_DO_APP],
  );
  segredoCifrado = cifrado.rows[0]!.segredo;

  await pool.query(
    "insert into auth.users (id, email) values ($1, 'loja-6664@invariant.test') on conflict do nothing",
    [USUARIO],
  );
  for (const org of [ORG_ANTIGA, ORG_NOVA, ORG_C, ORG_D]) {
    await pool.query(
      `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1, $2, 'Org 6664', 'Org 6664')`,
      [org, `org-6664-${org.slice(-2)}`],
    );
  }
  // A organização antiga desconectou a loja (botão ou `store/redact`): a linha
  // fica, com o número, e é isso que fazia o número casar duas vezes.
  await inserirIntegracao(ORG_ANTIGA, LOJA_REINSTALADA, "disconnected");
  // C tem a loja CONECTADA quando D a conecta também.
  await inserirIntegracao(ORG_C, LOJA_EM_DUAS, "healthy");
});

beforeEach(() => {
  h.auditoria.mockClear();
});

afterAll(async () => {
  await pool.end();
});

describe("Nuvemshop: a mesma loja reinstalada em outra organização", () => {
  it("o callback tira o número da linha desconectada da organização antiga", async () => {
    expect(await conectarPeloCallback(ORG_NOVA, LOJA_REINSTALADA)).toBe(200);

    expect(await lojaDa(ORG_NOVA)).toMatchObject({
      status: "healthy",
      store_metadata: { store_id: LOJA_REINSTALADA },
    });
    const antiga = await lojaDa(ORG_ANTIGA);
    expect(antiga.status).toBe("disconnected");
    expect(antiga.store_metadata).not.toHaveProperty("store_id");
    expect(antiga.store_metadata).toMatchObject({ store_id_anterior: LOJA_REINSTALADA });
  });

  it("o customers/redact da loja chega na organização nova, e só nela", async () => {
    const res = await postCustomerRedact(
      assinado("customer-redact", {
        store_id: LOJA_REINSTALADA,
        customer: { id: 501, email: "titular@exemplo.test" },
        event_id: "redact-6664-1",
      }),
    );
    expect(res.status).toBe(200);
    expect(await pedidosLgpd(ORG_NOVA)).toBe(1);
    expect(await pedidosLgpd(ORG_ANTIGA)).toBe(0);
  });

  it("os avisos de pedido da loja passam a resolver para a organização nova", async () => {
    const res = await postEvento(
      assinado("order-created", { store_id: LOJA_REINSTALADA, event: "order/created", id: 9001 }),
      { params: Promise.resolve({ event: "order-created" }) },
    );
    expect(res.status).toBe(200);
    expect(await avisos(ORG_NOVA, "order/created")).toBe(1);
    expect(await avisos(ORG_ANTIGA, "order/created")).toBe(0);
  });
});

describe("Nuvemshop: a mesma loja CONECTADA em duas organizações", () => {
  it("o callback não escolhe: a conectada da outra organização fica como está", async () => {
    expect(await conectarPeloCallback(ORG_D, LOJA_EM_DUAS)).toBe(200);
    expect(await lojaDa(ORG_C)).toMatchObject({
      status: "healthy",
      store_metadata: { store_id: LOJA_EM_DUAS },
    });
  });

  it("customers/redact responde 409 auditado, não 404 calado, e não cria pedido em nenhuma", async () => {
    const res = await postCustomerRedact(
      assinado("customer-redact", {
        store_id: LOJA_EM_DUAS,
        customer: { id: 502, email: "outro@exemplo.test" },
        event_id: "redact-6664-2",
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "state_conflict", message: "store_id_in_multiple_organizations" },
    });
    expect(h.auditoria).toHaveBeenCalledWith({
      action: "nuvemshop.webhook_store_in_multiple_orgs",
      metadata: { store_id: LOJA_EM_DUAS, event: "customer/redact" },
    });
    expect(await pedidosLgpd(ORG_C)).toBe(0);
    expect(await pedidosLgpd(ORG_D)).toBe(0);
  });

  it("o aviso de pedido também responde 409 auditado, não 200 `tenant_not_found`", async () => {
    const res = await postEvento(
      assinado("order-created", { store_id: LOJA_EM_DUAS, event: "order/created", id: 9002 }),
      { params: Promise.resolve({ event: "order-created" }) },
    );
    expect(res.status).toBe(409);
    expect(h.auditoria).toHaveBeenCalledWith({
      action: "nuvemshop.webhook_store_in_multiple_orgs",
      metadata: { store_id: LOJA_EM_DUAS, event: "order/created" },
    });
  });

  it("sem assinatura: 401 e nada na auditoria", async () => {
    const res = await postCustomerRedact(
      assinado("customer-redact", { store_id: LOJA_EM_DUAS, customer: { id: 503 } }, false),
    );
    expect(res.status).toBe(401);
    expect(h.auditoria).not.toHaveBeenCalled();
  });
});
