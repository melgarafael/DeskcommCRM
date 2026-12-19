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
vi.mock("@/lib/email/roteador", () => ({ sendEmail: vi.fn(async () => ({ ok: true, id: "m1" })) }));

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
import type { EventRow } from "@/lib/event-log/dispatcher";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";

const ORG_REDACT = "0644c600-0000-4000-8000-000000000001";
const ORG_DATA = "0644c600-0000-4000-8000-000000000002";
const ORG_STORE = "0644c600-0000-4000-8000-000000000003";
const ORG_FALHA = "0644c600-0000-4000-8000-000000000004";
const ORG_CURSO = "0644c600-0000-4000-8000-000000000005";
const ORG_JANELA = "0644c600-0000-4000-8000-000000000006";
const ORG_QUEDA = "0644c600-0000-4000-8000-000000000007";

const STORE_REDACT = "64461";
const STORE_DATA = "64462";
const STORE_STORE = "64463";
const STORE_FALHA = "64464";
const STORE_CURSO = "64465";
const STORE_JANELA = "64466";
const STORE_QUEDA = "64467";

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
    [ORG_CURSO, STORE_CURSO],
    [ORG_JANELA, STORE_JANELA],
    [ORG_QUEDA, STORE_QUEDA],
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
  await pool.query("drop trigger if exists trg_demora_e_falha_6504 on public.lgpd_requests");
  await pool.query("drop function if exists public.fn_demora_e_falha_6504()");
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

  // Minimização (migration 9768), de ponta a ponta com o worker real. Rodam
  // depois da contagem acima, que é a única que olha ORG_REDACT.
  const titularMinimo = (id: number) => ({
    id,
    email: `titular.${id}@exemplo.test`,
    phone: "+55 (11) 98888-7777",
    identification: "123.456.789-09",
  });
  async function lerPedido(pedidoId: string) {
    const { rows } = await pool.query<{ status: string; request_payload: Record<string, unknown> }>(
      "select status, request_payload from public.lgpd_requests where organization_id = $1 and id = $2",
      [ORG_REDACT, pedidoId],
    );
    return rows[0]!;
  }
  const rodarWorker = (pedidoId: string) =>
    processLgpdRedact({
      id: `ev-${pedidoId}-${Date.now()}`,
      organization_id: ORG_REDACT,
      event_type: "lgpd.redact_received",
      entity_kind: "lgpd_request",
      entity_id: pedidoId,
      payload: { request_id: pedidoId, scope: "contact" },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    } as unknown as EventRow);
  async function pedidoSemContato(titular: ReturnType<typeof titularMinimo>): Promise<string> {
    const res = await entregar("customer-redact", postCustomerRedact, {
      store_id: STORE_REDACT,
      event_id: `minimizacao-9768-${titular.id}`,
      customer: titular,
      orders_to_redact: [9001],
    });
    expect(res.status).toBe(200);
    const pedidoId = res.body.data?.request_id as string;
    // Sem contato no CRM: o documento nunca entra; e-mail e telefone ficam.
    const criado = await lerPedido(pedidoId);
    expect(criado.request_payload.customer).toEqual({ id: titular.id, email: titular.email, phone: titular.phone });
    expect(JSON.stringify(criado.request_payload)).not.toContain(titular.identification);
    return pedidoId;
  }
  async function contatoDaLoja(idNaLoja: number): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.contacts (organization_id, name, display_name, source, source_metadata)
       values ($1, 'Titular', 'Titular', 'nuvemshop', jsonb_build_object('nuvemshop_customer_id', $2::text))
       returning id`,
      [ORG_REDACT, String(idNaLoja)],
    );
    return rows[0]!.id;
  }
  const semContatoDoTitular = (payload: Record<string, unknown>, titular: ReturnType<typeof titularMinimo>) => {
    expect(payload.customer).toEqual({ id: titular.id });
    expect(payload.orders_to_redact).toEqual([9001]);
    const texto = JSON.stringify(payload);
    for (const dado of [titular.email, "98888", titular.identification]) expect(texto).not.toContain(dado);
  };

  it("customer/redact sem contato achado: e-mail e telefone ficam enquanto o pedido está aberto e saem quando ele conclui", async () => {
    const titular = titularMinimo(7009);
    const pedidoId = await pedidoSemContato(titular);

    // Ainda sem contato: `pending_review`, e os identificadores seguem lá.
    await rodarWorker(pedidoId);
    const emRevisao = await lerPedido(pedidoId);
    expect(emRevisao.status).toBe("pending_review");
    expect(emRevisao.request_payload.customer).toEqual({ id: titular.id, email: titular.email, phone: titular.phone });

    // O contato da loja aparece (a busca é a de sempre, pelo id na loja): o
    // worker conclui e o pedido fica só com o id.
    await contatoDaLoja(titular.id);
    await rodarWorker(pedidoId);
    const concluido = await lerPedido(pedidoId);
    expect(concluido.status).toBe("completed");
    semContatoDoTitular(concluido.request_payload, titular);
  });

  it("customer/redact cuja cascata lança até esgotar as tentativas: ao virar `failed`, o pedido fica só com o id", async () => {
    const titular = titularMinimo(7010);
    const pedidoId = await pedidoSemContato(titular);
    const contato = await contatoDaLoja(titular.id);
    await pool.query(`
      create or replace function public.fn_falha_9768() returns trigger language plpgsql as $$
      begin raise exception 'cascata_quebrada_9768'; end $$`);
    await pool.query(
      `create trigger trg_falha_9768 before update on public.contacts
       for each row when (old.id = '${contato}'::uuid) execute function public.fn_falha_9768()`,
    );
    try {
      // Tentativas 1 e 2: voltam a `received`, e e-mail e telefone seguem lá.
      for (const tentativa of [1, 2]) {
        expect((await rodarWorker(pedidoId)).detail).toBe("redact_failed_will_retry");
        const aberto = await lerPedido(pedidoId);
        expect([tentativa, aberto.status]).toEqual([tentativa, "received"]);
        expect(aberto.request_payload.customer).toEqual({ id: titular.id, email: titular.email, phone: titular.phone });
      }
      // Tentativa 3: `failed`, terminal.
      expect((await rodarWorker(pedidoId)).detail).toBe("redact_failed_terminal");
      const falhou = await lerPedido(pedidoId);
      expect(falhou.status).toBe("failed");
      semContatoDoTitular(falhou.request_payload, titular);
    } finally {
      await pool.query("drop trigger if exists trg_falha_9768 on public.contacts");
      await pool.query("drop function if exists public.fn_falha_9768()");
    }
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

  it("a reentrega que chega com a primeira em curso recebe 503; se a primeira falha, a tentativa seguinte cria o pedido (#6504)", async () => {
    // A primeira entrega demora (passa dos 3 s do Nuvemshop) e DEPOIS falha.
    // Com 200 na reentrega em curso, o Nuvemshop pararia de tentar e o pedido
    // LGPD nunca nasceria: a linha ficaria `error` sem ninguém para refazê-la.
    await pool.query(
      `create or replace function public.fn_demora_e_falha_6504() returns trigger
       language plpgsql as $$
       begin
         if new.organization_id = '${ORG_CURSO}'::uuid then
           perform pg_sleep(1.5);
           raise exception 'falha forcada 6504';
         end if;
         return new;
       end $$`,
    );
    await pool.query(
      `create trigger trg_demora_e_falha_6504 before insert on public.lgpd_requests
       for each row execute function public.fn_demora_e_falha_6504()`,
    );
    const corpo = {
      store_id: STORE_CURSO,
      customer: { id: 7005, email: "titular.curso@exemplo.test" },
    };

    let primeira: { status: number; body: CorpoResposta };
    let segunda: { status: number; body: CorpoResposta };
    try {
      const emCurso = entregar("customer-redact", postCustomerRedact, corpo);
      await vi.waitFor(async () => expect(await contarLog(ORG_CURSO, "customer/redact")).toBe(1), {
        timeout: 5_000,
        interval: 50,
      });
      segunda = await entregar("customer-redact", postCustomerRedact, corpo);
      primeira = await emCurso;
    } finally {
      await pool.query("drop trigger if exists trg_demora_e_falha_6504 on public.lgpd_requests");
      await pool.query("drop function if exists public.fn_demora_e_falha_6504()");
    }

    expect(segunda.status).toBe(503);
    expect(segunda.body.error).toEqual({ code: "unavailable", message: "lgpd_delivery_in_progress" });
    expect(primeira.status).toBe(500);
    expect(await contarPedidos(ORG_CURSO)).toBe(0);

    const terceira = await entregar("customer-redact", postCustomerRedact, corpo);
    expect(terceira.status).toBe(200);
    expect(terceira.body.data?.request_id).toEqual(expect.any(String));
    expect([
      await contarLog(ORG_CURSO, "customer/redact"),
      await contarPedidos(ORG_CURSO),
      await contarEventos(ORG_CURSO),
    ]).toEqual([1, 1, 1]);
  });

  it("store/redact fora da janela de reentrega (72 h) é pedido novo, na MESMA linha", async () => {
    const corpo = { store_id: STORE_JANELA, store_name: "Loja 6504" };
    const primeira = await entregar("store-redact", postStoreRedact, corpo);
    expect(primeira.status).toBe(200);

    // Dentro da janela, a mesma chave é reentrega.
    const reentrega = await entregar("store-redact", postStoreRedact, corpo);
    expect(reentrega.body.data).toEqual({ received: true, idempotent: true });

    // A loja reinstala e desinstala dias depois: a chave derivada é a mesma.
    await pool.query(
      `update public.webhook_events_log
          set processed_at = now() - interval '73 hours'
        where organization_id = $1 and provider = 'nuvemshop'`,
      [ORG_JANELA],
    );
    const novo = await entregar("store-redact", postStoreRedact, corpo);
    expect(novo.status).toBe(200);
    expect(novo.body.data?.request_id).toEqual(expect.any(String));
    expect(novo.body.data?.request_id).not.toBe(primeira.body.data?.request_id);
    expect([await contarLog(ORG_JANELA, "store/redact"), await contarPedidos(ORG_JANELA)]).toEqual([1, 2]);
  });

  it("entrega que caiu no meio é retomada passados 2 min, mesmo com reentregas em sequência (a graça não é refrescada)", async () => {
    const corpo = {
      store_id: STORE_QUEDA,
      customer: { id: 7007, email: "titular.queda@exemplo.test" },
    };
    await pool.query(
      `create or replace function public.fn_falha_6446() returns trigger
       language plpgsql as $$
       begin
         if new.organization_id = '${ORG_QUEDA}'::uuid then
           raise exception 'falha forcada 6504';
         end if;
         return new;
       end $$`,
    );
    await pool.query(
      `create trigger trg_falha_6446 before insert on public.lgpd_requests
       for each row execute function public.fn_falha_6446()`,
    );
    try {
      expect((await entregar("customer-redact", postCustomerRedact, corpo)).status).toBe(500);
    } finally {
      await pool.query("drop trigger if exists trg_falha_6446 on public.lgpd_requests");
      await pool.query("drop function if exists public.fn_falha_6446()");
    }

    // A tentativa seguinte reivindicou a linha e o processo caiu no meio,
    // há 90 s: a linha ficou `received`, sem ninguém trabalhando nela.
    await pool.query(
      `update public.webhook_events_log
          set status = 'received', processed_at = null, error_message = null,
              received_at = now() - interval '90 seconds'
        where organization_id = $1 and provider = 'nuvemshop'`,
      [ORG_QUEDA],
    );
    const { rows: antes } = await pool.query<{ r: string }>(
      `select received_at::text as r from public.webhook_events_log
        where organization_id = $1 and provider = 'nuvemshop'`,
      [ORG_QUEDA],
    );

    const dentroDaGraca = await entregar("customer-redact", postCustomerRedact, corpo);
    expect(dentroDaGraca.status).toBe(503);
    const { rows: depois } = await pool.query<{ r: string }>(
      `select received_at::text as r from public.webhook_events_log
        where organization_id = $1 and provider = 'nuvemshop'`,
      [ORG_QUEDA],
    );
    // Sem refresco: se a reentrega empurrasse o carimbo, tentativas a cada
    // menos de 2 min manteriam a linha "em curso" para sempre.
    expect(depois[0]?.r).toBe(antes[0]?.r);

    await pool.query(
      `update public.webhook_events_log
          set received_at = received_at - interval '60 seconds'
        where organization_id = $1 and provider = 'nuvemshop'`,
      [ORG_QUEDA],
    );
    const passadaAGraca = await entregar("customer-redact", postCustomerRedact, corpo);
    expect(passadaAGraca.status).toBe(200);
    expect(passadaAGraca.body.data?.request_id).toEqual(expect.any(String));
    expect([
      await contarLog(ORG_QUEDA, "customer/redact"),
      await contarPedidos(ORG_QUEDA),
      await contarEventos(ORG_QUEDA),
    ]).toEqual([1, 1, 1]);
  });
});
