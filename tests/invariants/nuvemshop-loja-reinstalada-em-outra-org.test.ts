/**
 * A MESMA LOJA DA NUVEMSHOP RECONECTADA EM OUTRA ORGANIZAÇÃO (revisão do #6664).
 *
 * Os webhooks acham a organização pelo número da loja com `.maybeSingle()`, e o
 * `store_id` da Nuvemshop não tem índice único entre organizações. A linha que
 * ficava na organização antiga fazia o número casar com duas linhas, e TODO
 * aviso da loja respondia 404 (ou 200 `tenant_not_found`): o `customers/redact`
 * se perdia junto.
 *
 * O teste roda o CALLBACK, as ROTAS e o WORKER de LGPD de verdade contra o
 * Postgres do `pnpm test:db` (só o transporte do Supabase é trocado por
 * `pgComoSupabase`; a troca de código com a Nuvemshop, o registro de webhooks,
 * o `state` e a marca são dublês). Mede:
 *  - a liberação: a linha antiga, em qualquer status, é desconectada, perde as
 *    credenciais e o número, com auditoria na organização antiga;
 *  - os avisos da loja e os pedidos de cliente vão SÓ para a organização nova;
 *  - a trava do `store/redact`: perto de uma troca, o pedido vai para revisão
 *    sem destruir nada; longe dela, o fluxo normal segue;
 *  - a corrida (duas conectadas): as quatro rotas respondem 409 auditado, e só
 *    para quem assina.
 */
import { createHmac, randomUUID } from "node:crypto";
import pg from "pg";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type * as ModuloOauth from "@/lib/nuvemshop/oauth";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { pgComoSupabase } from "../pg-como-supabase";

const h = vi.hoisted(() => ({
  auditoria: vi.fn(async (_entrada: Record<string, unknown>) => undefined),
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
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ valor: null }) }));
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
import { POST as postCustomerDataRequest } from "@/app/api/v1/webhooks/nuvemshop/customer-data-request/route";
import { POST as postCustomerRedact } from "@/app/api/v1/webhooks/nuvemshop/customer-redact/route";
import { POST as postStoreRedact } from "@/app/api/v1/webhooks/nuvemshop/store-redact/route";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";

const USUARIO = "06664a00-0000-4000-8000-0000000000aa";
const CHAVE_MESTRA = "chave-de-teste-6664-com-pelo-menos-32-caracteres";
const SEGREDO_DO_APP = "segredo-do-app-nuvemshop-6664";

let segredoCifrado: Buffer;
let sequencia = 0;

/** Uma organização nova por chamada: cada caso tem as suas, sem herança entre testes. */
async function novaOrg(): Promise<string> {
  sequencia += 1;
  const id = `06664a00-0000-4000-8000-${String(sequencia).padStart(12, "0")}`;
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Org 6664', 'Org 6664')`,
    [id, `org-6664-${sequencia}`],
  );
  return id;
}

function novaLoja(): string {
  sequencia += 1;
  return String(666_000 + sequencia);
}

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

interface Linha {
  id: string;
  status: string;
  store_metadata: Record<string, unknown>;
  token: string;
  renovacao: string | null;
}
async function integracaoDa(org: string): Promise<Linha> {
  const { rows } = await pool.query<Linha>(
    `select id, status, store_metadata,
            encode(oauth_access_token_encrypted, 'hex') as token,
            encode(oauth_refresh_token_encrypted, 'hex') as renovacao
       from public.tenant_integrations
      where organization_id = $1 and provider = 'nuvemshop'`,
    [org],
  );
  return rows[0]!;
}

async function pedidosLgpd(org: string, tipo: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "select count(*)::int as n from public.lgpd_requests where organization_id = $1 and request_type = $2",
    [org, tipo],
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

const DIA_MS = 24 * 60 * 60 * 1000;
const haDias = (dias: number) => new Date(Date.now() - dias * DIA_MS).toISOString();

/** A conexão da loja; `conectadaEm` é o `last_sync_at` que o OAuth grava. */
async function inserirIntegracao(
  org: string,
  loja: string,
  status: string,
  conectadaEm: string | null = null,
): Promise<void> {
  await pool.query(
    `insert into public.tenant_integrations
       (organization_id, provider, oauth_access_token_encrypted, oauth_refresh_token_encrypted,
        webhook_secret_encrypted, status, store_metadata, last_sync_at)
     values ($1, 'nuvemshop', $2, $2, $2, $3, $4::jsonb, $5::timestamptz)`,
    [org, segredoCifrado, status, JSON.stringify({ store_id: loja }), conectadaEm],
  );
}

async function pedidoDaLoja(org: string): Promise<void> {
  await pool.query(
    `insert into public.orders (organization_id, external_id, external_provider, customer_external_id,
                                status, total_cents, ordered_at, payload)
     values ($1, $2, 'nuvemshop', '77', 'paid', 9900, now(), '{"customer":{"id":77}}'::jsonb)`,
    [org, randomUUID()],
  );
}

async function pedidosAnonimizados(org: string): Promise<{ total: number; anonimizados: number }> {
  const { rows } = await pool.query<{ total: number; anonimizados: number }>(
    `select count(*)::int as total, count(*) filter (where is_anonymized)::int as anonimizados
       from public.orders where organization_id = $1`,
    [org],
  );
  return rows[0]!;
}

/** A loja estava em `antiga` (no status dado) e foi conectada em `nova` pelo callback. */
async function reinstalar(statusAntigo = "healthy"): Promise<{ antiga: string; nova: string; loja: string }> {
  const [antiga, nova, loja] = [await novaOrg(), await novaOrg(), novaLoja()];
  await inserirIntegracao(antiga, loja, statusAntigo);
  expect(await conectarPeloCallback(nova, loja)).toBe(200);
  return { antiga, nova, loja };
}

/**
 * Uma linha `nuvemshop.store_released_to_other_org` de 2 dias atrás, direto na
 * tabela (a auditoria é dublê neste arquivo). `servico` é o `bypassed_rls` que
 * o callback grava. O filtro da trava reduz o ruído (linha sem a marca ou sem
 * organização não conta), mas não prova a origem: um membro logado consegue
 * gravar `bypassed_rls = true` na própria organização, e uma linha forjada
 * assim só segura o pedido em revisão.
 */
async function auditarLiberacao(
  loja: string,
  { organizacao, servico }: { organizacao: string | null; servico: boolean },
): Promise<void> {
  await pool.query(
    `insert into public.api_audit_log (organization_id, action, resource_type, metadata, bypassed_rls, created_at)
     values ($1, 'nuvemshop.store_released_to_other_org', 'tenant_integration', $2::jsonb, $3, $4::timestamptz)`,
    [organizacao, JSON.stringify({ store_id: loja }), servico, haDias(2)],
  );
}

/** O `store/redact` da loja chega pela rota real; devolve o id do pedido criado. */
async function storeRedactPelaRota(loja: string): Promise<string> {
  const res = await postStoreRedact(assinado("store-redact", { store_id: loja, store_name: "Loja" }));
  expect(res.status).toBe(200);
  const { data } = (await res.json()) as { data: { request_id: string } };
  return data.request_id;
}

/** O worker processa o pedido `tenant`; devolve o desfecho e a linha do pedido. */
async function processar(org: string, pedido: string): Promise<{ detail?: string; linha: Record<string, unknown> }> {
  const r = await processLgpdRedact({
    id: randomUUID(),
    organization_id: org,
    event_type: "lgpd.redact_received",
    entity_kind: "lgpd_request",
    entity_id: pedido,
    payload: { request_id: pedido, scope: "tenant", emergency: true },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  } as unknown as EventRow);
  const { rows } = await pool.query(
    "select status, error_message, result from public.lgpd_requests where id = $1",
    [pedido],
  );
  return { detail: r.detail, linha: rows[0] };
}

const auditadas = (acao: string) =>
  h.auditoria.mock.calls.map(([e]) => e).filter((e) => e["action"] === acao);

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
});

beforeEach(() => {
  h.auditoria.mockClear();
});

afterAll(async () => {
  await pool.end();
});

describe("Nuvemshop: a mesma loja reconectada em outra organização", () => {
  it.each(["healthy", "token_expired", "disconnected"])(
    "a linha antiga %s é liberada: desconectada, sem credencial e sem o número da loja",
    async (statusAntigo) => {
      const { antiga, nova, loja } = await reinstalar(statusAntigo);

      expect(await integracaoDa(nova)).toMatchObject({
        status: "healthy",
        store_metadata: { store_id: loja },
      });
      const linha = await integracaoDa(antiga);
      expect(linha).toMatchObject({ status: "disconnected", token: "", renovacao: null });
      expect(linha.store_metadata).not.toHaveProperty("store_id");

      // Auditado na organização ANTIGA, só com ids.
      expect(auditadas("nuvemshop.store_released_to_other_org")).toEqual([
        {
          action: "nuvemshop.store_released_to_other_org",
          organizationId: antiga,
          resourceType: "tenant_integration",
          resourceId: linha.id,
          metadata: { store_id: loja },
          bypassedRls: true,
        },
      ]);
    },
  );

  it("os avisos de pedido da loja passam a resolver para a organização nova", async () => {
    const { antiga, nova, loja } = await reinstalar();
    const res = await postEvento(
      assinado("order-created", { store_id: loja, event: "order/created", id: 9001 }),
      { params: Promise.resolve({ event: "order-created" }) },
    );
    expect(res.status).toBe(200);
    expect(await avisos(nova, "order/created")).toBe(1);
    expect(await avisos(antiga, "order/created")).toBe(0);
  });

  it("o customers/redact vai SÓ para a organização nova, e a reentrega não duplica", async () => {
    const { antiga, nova, loja } = await reinstalar();
    const corpo = { store_id: loja, customer: { id: 501 }, event_id: `redact-${loja}` };

    expect((await postCustomerRedact(assinado("customer-redact", corpo))).status).toBe(200);
    expect([await pedidosLgpd(nova, "redact"), await pedidosLgpd(antiga, "redact")]).toEqual([1, 0]);

    expect((await postCustomerRedact(assinado("customer-redact", corpo))).status).toBe(200);
    expect([await pedidosLgpd(nova, "redact"), await pedidosLgpd(antiga, "redact")]).toEqual([1, 0]);
  });

  it("o customers/data_request vai SÓ para a organização nova", async () => {
    const { antiga, nova, loja } = await reinstalar();
    const res = await postCustomerDataRequest(
      assinado("customer-data-request", {
        store_id: loja,
        customer: { id: 502 },
        data_request: { id: 8800 + sequencia },
      }),
    );
    expect(res.status).toBe(200);
    expect([await pedidosLgpd(nova, "data_request"), await pedidosLgpd(antiga, "data_request")]).toEqual([1, 0]);
  });
});

describe("Nuvemshop: a trava do store/redact perto de uma troca de organização", () => {
  it("reinstalação recente: o store/redact cai na nova e ela fica intacta, em revisão", async () => {
    const { antiga, nova, loja } = await reinstalar();
    await pedidoDaLoja(antiga);
    await pedidoDaLoja(nova);

    const { detail, linha } = await processar(nova, await storeRedactPelaRota(loja));

    expect(detail).toBe("pending_review_store_redact_reinstalacao_recente");
    expect(linha).toMatchObject({ status: "pending_review", error_message: "store_redact_reinstalacao_recente" });
    expect(await integracaoDa(nova)).toMatchObject({ status: "healthy", store_metadata: { store_id: loja } });
    expect((await integracaoDa(nova)).token).not.toBe("");
    expect(await pedidosAnonimizados(nova)).toEqual({ total: 1, anonimizados: 0 });
    expect(await pedidosAnonimizados(antiga)).toEqual({ total: 1, anonimizados: 0 });
  });

  it("a liberação auditada também trava, mesmo com a conexão antiga", async () => {
    const [org, loja] = [await novaOrg(), novaLoja()];
    await inserirIntegracao(org, loja, "healthy", haDias(30));
    await pedidoDaLoja(org);
    // A auditoria real é um dublê aqui: a linha vai direto para a tabela.
    await auditarLiberacao(loja, { organizacao: await novaOrg(), servico: true });

    const { detail } = await processar(org, await storeRedactPelaRota(loja));

    expect(detail).toBe("pending_review_store_redact_reinstalacao_recente");
    expect(await integracaoDa(org)).toMatchObject({ status: "healthy" });
    expect(await pedidosAnonimizados(org)).toEqual({ total: 1, anonimizados: 0 });
  });

  it("reconexão DEPOIS da chegada, antes do processamento, também trava", async () => {
    const [org, loja] = [await novaOrg(), novaLoja()];
    await inserirIntegracao(org, loja, "healthy", haDias(10));
    await pedidoDaLoja(org);
    const pedido = await storeRedactPelaRota(loja);
    // A loja foi conectada de novo entre a chegada do aviso e o worker.
    await pool.query(
      `update public.tenant_integrations set last_sync_at = now() + interval '1 minute'
        where organization_id = $1 and provider = 'nuvemshop'`,
      [org],
    );

    expect((await processar(org, pedido)).detail).toBe("pending_review_store_redact_reinstalacao_recente");
    expect(await integracaoDa(org)).toMatchObject({ status: "healthy" });
    expect(await pedidosAnonimizados(org)).toEqual({ total: 1, anonimizados: 0 });
  });

  it.each([
    ["sem bypassed_rls", { servico: false, comOrganizacao: true }],
    ["sem organização", { servico: true, comOrganizacao: false }],
  ] as const)("uma linha de liberação %s não aciona a trava", async (_rotulo, forma) => {
    const [org, loja] = [await novaOrg(), novaLoja()];
    await inserirIntegracao(org, loja, "healthy", haDias(10));
    await pedidoDaLoja(org);
    await auditarLiberacao(loja, {
      organizacao: forma.comOrganizacao ? await novaOrg() : null,
      servico: forma.servico,
    });

    expect((await processar(org, await storeRedactPelaRota(loja))).detail).toBe("tenant_completed");
    expect(await pedidosAnonimizados(org)).toEqual({ total: 1, anonimizados: 1 });
  });

  it("sem troca recente: o store/redact segue o fluxo normal", async () => {
    const [org, loja] = [await novaOrg(), novaLoja()];
    await inserirIntegracao(org, loja, "healthy", haDias(10));
    await pedidoDaLoja(org);

    const { detail, linha } = await processar(org, await storeRedactPelaRota(loja));

    expect(detail).toBe("tenant_completed");
    expect(linha).toMatchObject({ status: "completed" });
    expect(await integracaoDa(org)).toMatchObject({ status: "disconnected", token: "" });
    expect(await pedidosAnonimizados(org)).toEqual({ total: 1, anonimizados: 1 });
  });

  it("aprovado na revisão: a trava não para de novo, e o fluxo normal segue", async () => {
    const { nova, loja } = await reinstalar();
    await pedidoDaLoja(nova);
    const pedido = await storeRedactPelaRota(loja);
    expect((await processar(nova, pedido)).detail).toBe("pending_review_store_redact_reinstalacao_recente");

    // O que a rota de aprovação grava: a marca no pedido e o estado de volta.
    await pool.query(
      `update public.lgpd_requests
          set status = 'processing', attempts = 0,
              request_payload = request_payload || '{"aprovacao_manual": true}'::jsonb
        where id = $1`,
      [pedido],
    );

    expect((await processar(nova, pedido)).detail).toBe("tenant_completed");
    expect(await integracaoDa(nova)).toMatchObject({ status: "disconnected", token: "" });
    expect(await pedidosAnonimizados(nova)).toEqual({ total: 1, anonimizados: 1 });
  });
});

describe("Nuvemshop: a mesma loja CONECTADA em duas organizações (a corrida)", () => {
  let loja: string;
  let orgC: string;
  let orgD: string;

  beforeAll(async () => {
    [orgC, orgD, loja] = [await novaOrg(), await novaOrg(), novaLoja()];
    // Duas conexões simultâneas: cada callback liberou a outra ANTES de a outra
    // gravar. O callback sozinho não produz este estado; a corrida, sim.
    await inserirIntegracao(orgC, loja, "healthy");
    await inserirIntegracao(orgD, loja, "healthy");
  });

  const rotas = [
    ["customer/redact", "customer-redact", (r: NextRequest) => postCustomerRedact(r)],
    ["customer/data_request", "customer-data-request", (r: NextRequest) => postCustomerDataRequest(r)],
    ["store/redact", "store-redact", (r: NextRequest) => postStoreRedact(r)],
    [
      "order/created",
      "order-created",
      (r: NextRequest) => postEvento(r, { params: Promise.resolve({ event: "order-created" }) }),
    ],
  ] as const;

  it.each(rotas)("%s responde 409 auditado, não 404 calado, e não cria pedido", async (evento, rota, post) => {
    const res = await post(assinado(rota, { store_id: loja, event: evento, id: 1, customer: { id: 503 } }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "state_conflict", message: "store_id_in_multiple_organizations" },
    });
    expect(h.auditoria).toHaveBeenCalledWith({
      action: "nuvemshop.webhook_store_in_multiple_orgs",
      metadata: { store_id: loja, event: evento },
    });
    const { rows } = await pool.query<{ n: number }>(
      "select count(*)::int as n from public.lgpd_requests where organization_id = any($1)",
      [[orgC, orgD]],
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("sem assinatura: 401 e nada na auditoria", async () => {
    const res = await postCustomerRedact(
      assinado("customer-redact", { store_id: loja, customer: { id: 504 } }, false),
    );
    expect(res.status).toBe(401);
    expect(h.auditoria).not.toHaveBeenCalled();
  });
});
