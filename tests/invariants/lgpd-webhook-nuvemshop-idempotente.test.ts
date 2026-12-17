/**
 * A MESMA NOTIFICAÇÃO LGPD DA NUVEMSHOP ENTREGUE DUAS VEZES NÃO CRIA DOIS PEDIDOS (#6446).
 *
 * As três rotas LGPD (`customer/redact`, `customer/data_request`, `store/redact`)
 * confiavam no `23505` do insert em `webhook_events_log`, mas o único índice
 * único da tabela cobria só os provedores de cobrança. Sem o índice parcial da
 * Nuvemshop, a mesma entrega criava duas linhas no log, dois pedidos em
 * `lgpd_requests` e dois eventos `lgpd.redact_received`.
 *
 * O teste roda as ROTAS DE VERDADE contra o Postgres do `pnpm test:db` (só o
 * transporte do Supabase é trocado por `pgComoSupabase`) e mede as três tabelas.
 * Também cobre a entrega pelo menos uma vez: falha ao criar o pedido depois de
 * gravar o log não pode deixar o log órfão, senão a reentrega responde
 * `idempotent` e o pedido some.
 */
import { createHmac } from "node:crypto";
import pg from "pg";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const port = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  host: "127.0.0.1",
  port,
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});
const baseAdapter = pgComoSupabase(pool);
// O adaptador genérico serializa argumento `object` como JSON; o ciphertext
// chega do `select` como Buffer (bytea do pg). Aqui o RPC de decifragem recebe
// o bytea do jeito que o Postgres espera — é só transporte, a função é a real.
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

import { POST as postCustomerDataRequest } from "@/app/api/v1/webhooks/nuvemshop/customer-data-request/route";
import { POST as postCustomerRedact } from "@/app/api/v1/webhooks/nuvemshop/customer-redact/route";
import { POST as postStoreRedact } from "@/app/api/v1/webhooks/nuvemshop/store-redact/route";

const ORG_REDACT = "0644c600-0000-4000-8000-000000000001";
const ORG_DATA = "0644c600-0000-4000-8000-000000000002";
const ORG_STORE = "0644c600-0000-4000-8000-000000000003";
const ORG_FALHA = "0644c600-0000-4000-8000-000000000004";

const STORE_REDACT = "64461";
const STORE_DATA = "64462";
const STORE_STORE = "64463";
const STORE_FALHA = "64464";

const CHAVE_MESTRA = "chave-de-teste-6446-com-pelo-menos-32-caracteres";
const SEGREDO_WEBHOOK = "segredo-webhook-nuvemshop-6446";

type Rota = (req: NextRequest) => Promise<{
  status: number;
  json: () => Promise<unknown>;
}>;

type CorpoResposta = {
  data?: Record<string, unknown>;
  error?: { code?: string; message?: string };
};

function requisicao(rota: string, corpo: Record<string, unknown>): NextRequest {
  const raw = JSON.stringify(corpo);
  const assinatura = createHmac("sha256", SEGREDO_WEBHOOK).update(raw, "utf8").digest("hex");
  return new NextRequest(`http://localhost/api/v1/webhooks/nuvemshop/${rota}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-linkedstore-hmac-sha256": assinatura,
    },
    body: raw,
  });
}

async function entregar(
  rota: string,
  post: Rota,
  corpo: Record<string, unknown>,
): Promise<{ status: number; body: CorpoResposta }> {
  const res = await post(requisicao(rota, corpo));
  return { status: res.status, body: (await res.json()) as CorpoResposta };
}

async function contarLog(org: string, eventType: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n
       from public.webhook_events_log
      where organization_id = $1
        and provider = 'nuvemshop'
        and event_type = $2`,
    [org, eventType],
  );
  return rows[0]?.n ?? 0;
}

async function contarPedidos(org: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "select count(*)::int as n from public.lgpd_requests where organization_id = $1",
    [org],
  );
  return rows[0]?.n ?? 0;
}

async function contarEventos(org: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n
       from public.event_log
      where organization_id = $1
        and event_type = 'lgpd.redact_received'`,
    [org],
  );
  return rows[0]?.n ?? 0;
}

beforeAll(async () => {
  await pool.query(
    `insert into private.app_secrets (name, value)
     values ('nuvemshop_oauth_key', $1)
     on conflict (name) do update set value = excluded.value`,
    [CHAVE_MESTRA],
  );
  const cifrado = await pool.query<{ segredo: Buffer }>(
    "select public.fn_encrypt_oauth($1) as segredo",
    [SEGREDO_WEBHOOK],
  );
  const segredo = cifrado.rows[0]?.segredo;
  if (!segredo) throw new Error("fn_encrypt_oauth não devolveu o segredo cifrado");

  for (const [org, storeId] of [
    [ORG_REDACT, STORE_REDACT],
    [ORG_DATA, STORE_DATA],
    [ORG_STORE, STORE_STORE],
    [ORG_FALHA, STORE_FALHA],
  ] as const) {
    await pool.query(
      `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1, $2, 'Org 6446', 'Org 6446')`,
      [org, `org-6446-${storeId}`],
    );
    await pool.query(
      `insert into public.tenant_integrations
         (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted, status, store_metadata)
       values ($1, 'nuvemshop', $2, $2, 'healthy', $3::jsonb)`,
      [org, segredo, JSON.stringify({ store_id: storeId })],
    );
  }
});

afterAll(async () => {
  await pool.query("drop trigger if exists trg_falha_6446 on public.lgpd_requests");
  await pool.query("drop function if exists public.fn_falha_6446()");
  await pool.end();
});

describe("webhooks LGPD da Nuvemshop — a reentrega não duplica o pedido", () => {
  it("customer/redact: duas entregas iguais ficam em 1 log, 1 pedido e 1 evento", async () => {
    const corpo = {
      store_id: STORE_REDACT,
      customer: { id: 7001, email: "titular.redact@exemplo.test" },
    };

    const primeira = await entregar("customer-redact", postCustomerRedact, corpo);
    const segunda = await entregar("customer-redact", postCustomerRedact, corpo);

    expect([primeira.status, segunda.status]).toEqual([200, 200]);
    expect(primeira.body.data).toMatchObject({ received: true });
    expect(primeira.body.data?.request_id).toEqual(expect.any(String));
    expect([
      await contarLog(ORG_REDACT, "customer/redact"),
      await contarPedidos(ORG_REDACT),
      await contarEventos(ORG_REDACT),
    ]).toEqual([1, 1, 1]);
    expect(segunda.body.data).toEqual({ received: true, idempotent: true });
  });

  it("customer/data_request: a reentrega é idempotente, mas outro data_request.id é pedido novo", async () => {
    const corpo = {
      store_id: STORE_DATA,
      customer: { id: 7002, email: "titular.data@exemplo.test" },
      data_request: { id: "dr-6446-1" },
    };

    const primeira = await entregar("customer-data-request", postCustomerDataRequest, corpo);
    const segunda = await entregar("customer-data-request", postCustomerDataRequest, corpo);

    expect([primeira.status, segunda.status]).toEqual([200, 200]);
    expect(primeira.body.data?.request_id).toEqual(expect.any(String));
    expect([
      await contarLog(ORG_DATA, "customer/data_request"),
      await contarPedidos(ORG_DATA),
    ]).toEqual([1, 1]);
    expect(segunda.body.data).toEqual({ received: true, idempotent: true });

    // O mesmo titular pedindo de novo meses depois traz outro data_request.id:
    // não pode ser tratado como repetição da entrega anterior.
    const novo = await entregar("customer-data-request", postCustomerDataRequest, {
      ...corpo,
      data_request: { id: "dr-6446-2" },
    });
    expect(novo.status).toBe(200);
    expect(novo.body.data?.request_id).toEqual(expect.any(String));
    expect(novo.body.data?.idempotent).toBeUndefined();
    expect(await contarLog(ORG_DATA, "customer/data_request")).toBe(2);
    expect(await contarPedidos(ORG_DATA)).toBe(2);
  });

  it("store/redact: duas entregas iguais ficam em 1 log, 1 pedido e 1 evento", async () => {
    const corpo = {
      store_id: STORE_STORE,
      store_name: "Loja 6446",
      app_version: "1.0.0",
    };

    const primeira = await entregar("store-redact", postStoreRedact, corpo);
    const segunda = await entregar("store-redact", postStoreRedact, corpo);

    expect([primeira.status, segunda.status]).toEqual([200, 200]);
    expect(primeira.body.data?.request_id).toEqual(expect.any(String));
    expect([
      await contarLog(ORG_STORE, "store/redact"),
      await contarPedidos(ORG_STORE),
      await contarEventos(ORG_STORE),
    ]).toEqual([1, 1, 1]);
    expect(segunda.body.data).toEqual({ received: true, idempotent: true });
  });

  it("falha depois de gravar o pedido não deixa log órfão: a reentrega grava o pedido", async () => {
    await pool.query(
      `create or replace function public.fn_falha_6446() returns trigger
       language plpgsql as $$
       begin
         if new.organization_id = '${ORG_FALHA}'::uuid then
           raise exception 'falha forcada 6446';
         end if;
         return new;
       end $$`,
    );
    await pool.query(
      `create trigger trg_falha_6446 before insert on public.lgpd_requests
       for each row execute function public.fn_falha_6446()`,
    );

    const corpo = {
      store_id: STORE_FALHA,
      customer: { id: 7004, email: "titular.falha@exemplo.test" },
    };

    try {
      const falhou = await entregar("customer-redact", postCustomerRedact, corpo);
      expect(falhou.status).toBe(500);
    } finally {
      await pool.query("drop trigger if exists trg_falha_6446 on public.lgpd_requests");
      await pool.query("drop function if exists public.fn_falha_6446()");
    }

    const reentrega = await entregar("customer-redact", postCustomerRedact, corpo);
    expect(reentrega.status).toBe(200);
    expect(reentrega.body.data?.request_id).toEqual(expect.any(String));
    expect(reentrega.body.data?.idempotent).toBeUndefined();
    expect(await contarPedidos(ORG_FALHA)).toBe(1);
    expect(await contarLog(ORG_FALHA, "customer/redact")).toBe(1);
    expect(await contarEventos(ORG_FALHA)).toBe(1);
  });
});
