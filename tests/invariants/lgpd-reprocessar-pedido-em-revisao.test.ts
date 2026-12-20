/**
 * O pedido de exclusão em revisão (`pending_review`): a retentativa tenta de novo
 * o que falhou (o contato, ou o pedido da loja no `store/redact`), o operador o reprocessa pela rota de aprovação, e as
 * guardas de estado impedem que uma gravação atrasada reabra ou suje um pedido
 * que outra execução já mudou.
 *
 * Worker, rotas, cascata e banco são os reais (baseline efêmero); o
 * `pgComoSupabase` troca só o transporte. A "outra execução" que muda o pedido no
 * meio da passada é um gatilho em `orders`: o worker limpa os pedidos da loja
 * depois de assumir o pedido e antes de fechá-lo, então o gatilho dispara
 * exatamente na janela que as guardas protegem.
 */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

const h = vi.hoisted(() => ({
  /** Roda entre a leitura do pedido e a gravação da rota de aprovação. */
  antesDoPerfil: null as null | (() => Promise<void>),
  audit: [] as Array<{ action: string; metadata?: Record<string, unknown> }>,
  /** A organização ativa da sessão que aprova. */
  orgAtual: "",
  /** Roda durante o envio do e-mail do art. 12.º: a janela entre a leitura e a gravação da rota. */
  duranteOEnvio: null as null | (() => Promise<void>),
  enviados: 0,
  /** Roda depois de cada leitura do pedido pelo worker: segura duas execuções lado a lado. */
  depoisDeLer: null as null | (() => Promise<void>),
  /** Roda antes do `emit_event`: o worker assumindo o pedido entre a transição e o evento. */
  antesDoEvento: null as null | (() => Promise<void>),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    ...database,
    rpc: async (nome: string, args: Record<string, unknown>) => {
      const gancho = nome === "emit_event" ? h.antesDoEvento : null;
      if (gancho) {
        h.antesDoEvento = null;
        await gancho();
      }
      return database.rpc(nome as never, args as never);
    },
  }),
}));
vi.mock("@/lib/lgpd/repository", async (orig) => {
  const real = await orig<typeof import("@/lib/lgpd/repository")>();
  return {
    ...real,
    findLgpdRequest: vi.fn(async (...args: Parameters<typeof real.findLgpdRequest>) => {
      const lido = await real.findLgpdRequest(...args);
      if (h.depoisDeLer) await h.depoisDeLer();
      return lido;
    }),
  };
});
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (a: { action: string; metadata?: Record<string, unknown> }) => {
    h.audit.push(a);
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/email/roteador", () => ({
  sendEmail: vi.fn(async () => {
    h.enviados++;
    const gancho = h.duranteOEnvio;
    h.duranteOEnvio = null;
    if (gancho) await gancho();
    return { ok: true, id: "m1" };
  }),
}));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ valor: null }) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "u1", email: "ana@loja.test", full_name: "Ana Lima", idioma: "pt-BR" },
    org: { orgId: h.orgAtual, role: "admin" },
  })),
}));
vi.mock("@/lib/legal/perfil-do-pais", async (orig) => {
  const real = await orig<typeof import("@/lib/legal/perfil-do-pais")>();
  return {
    ...real,
    perfilDaOrganizacao: vi.fn(async (...args: Parameters<typeof real.perfilDaOrganizacao>) => {
      const gancho = h.antesDoPerfil;
      h.antesDoPerfil = null;
      if (gancho) await gancho();
      return real.perfilDaOrganizacao(...args);
    }),
  };
});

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
import { triggerSlaAlarm } from "@/lib/lgpd/sla-alarm";
import type { LgpdRequest } from "@/lib/lgpd/types";
import { POST as aprovar } from "@/app/api/v1/lgpd/requests/[id]/approve/route";
import { POST as avisarArt12 } from "@/app/api/v1/lgpd/requests/[id]/art12/route";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";

const ORG = "0a7e0000-0000-4000-8000-000000000001";
const LOJA_RETENTA = "0a7e0000-0000-4000-8000-000000000002";
const LOJA_REPROCESSA = "0a7e0000-0000-4000-8000-000000000003";
const ORG_PT = "0a7e0000-0000-4000-8000-000000000004";
const LOJA_SEGUIU = "0a7e0000-0000-4000-8000-000000000005";
const ORGS = [ORG, LOJA_RETENTA, LOJA_REPROCESSA, ORG_PT, LOJA_SEGUIU];
const RECEBIDO = "2026-12-01T12:00:00.000Z";
const DUE = "2026-12-22T00:00:00.000Z";

type Pedido = {
  status: string;
  attempts: number;
  error_message: string | null;
  request_payload: Record<string, unknown> | null;
};

async function pedidoLgpd(campos: {
  org: string;
  escopo: "contact" | "tenant";
  status?: string;
  attempts?: number;
  errorMessage?: string | null;
  contato?: string | null;
  cliente?: string | null;
  payload?: Record<string, unknown>;
}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into lgpd_requests
       (id, organization_id, request_type, source, contact_id, external_customer_id, status, attempts,
        error_message, received_at, due_at, request_payload, scope)
     values ($1, $2, $3, 'nuvemshop', $4, $5, $6, $7, $8, now(), $9, $10::jsonb, $11)`,
    [
      id,
      campos.org,
      campos.escopo === "tenant" ? "store_redact" : "redact",
      campos.contato ?? null,
      campos.cliente ?? null,
      campos.status ?? "received",
      campos.attempts ?? 0,
      campos.errorMessage ?? null,
      DUE,
      JSON.stringify(campos.payload ?? { store_id: "123" }),
      campos.escopo,
    ],
  );
  return id;
}

async function lerPedido(id: string): Promise<Pedido> {
  const { rows } = await pool.query(
    "select status, attempts, error_message, request_payload from lgpd_requests where id = $1",
    [id],
  );
  return rows[0] as Pedido;
}

function evento(pedidoId: string, org: string, escopo: string, payload: Record<string, unknown> = {}): EventRow {
  return {
    id: randomUUID(),
    organization_id: org,
    event_type: "lgpd.redact_received",
    entity_kind: "lgpd_request",
    entity_id: pedidoId,
    payload: { request_id: pedidoId, scope: escopo, ...payload },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  } as EventRow;
}

async function contato(org: string, campos: { id?: string; anonimizado?: boolean; telefone?: string } = {}) {
  const id = campos.id ?? randomUUID();
  await pool.query(
    `insert into contacts(id, organization_id, name, display_name, phone_number, is_anonymized, anonymized_at)
     values ($1, $2, 'Titular', 'Titular', $3, $4, case when $4 then now() end)`,
    [id, org, campos.telefone ?? null, campos.anonimizado ?? false],
  );
  return id;
}

async function quebrarContato(id: string) {
  await pool.query(`
    create or replace function public.teste_quebra_contato() returns trigger language plpgsql as $$
    begin raise exception 'contato quebrado de proposito'; end $$`);
  await pool.query(
    `create trigger teste_quebra_contato before update on public.contacts for each row
     when (old.id = '${id}'::uuid) execute function public.teste_quebra_contato()`,
  );
}

async function consertarContato() {
  await pool.query("drop trigger if exists teste_quebra_contato on public.contacts");
}

/**
 * A outra execução: quando o worker limpa o pedido da loja `externalId`, o
 * pedido de LGPD muda para `status` e ganha as chaves de `chaves` no payload.
 */
async function outraExecucaoMuda(externalId: string, pedidoLgpdId: string, status: string, chaves: object = {}) {
  await pool.query(`
    create or replace function public.teste_outra_execucao() returns trigger language plpgsql as $$
    begin
      update public.lgpd_requests
         set status = tg_argv[1], request_payload = request_payload || tg_argv[2]::jsonb
       where id = tg_argv[0]::uuid;
      return new;
    end $$`);
  await pool.query(
    `create trigger teste_outra_execucao before update on public.orders for each row
     when (old.organization_id = '${ORG}'::uuid and old.external_id = '${externalId}')
     execute function public.teste_outra_execucao('${pedidoLgpdId}', '${status}', '${JSON.stringify(chaves)}')`,
  );
}

/**
 * Nasce um minuto no passado: o corte do `store/redact` é `created_at <= received_at`,
 * e o worker lê `received_at` como `Date` (milissegundos). Com os dois em `now()`,
 * um pedido gravado no mesmo milissegundo do pedido LGPD ficava microssegundos
 * DEPOIS do corte truncado, e o caso falhava por sorteio (CI do #6671).
 */
async function pedidoDaLoja(externalId: string, cliente: string, org = ORG) {
  await pool.query(
    `insert into orders (organization_id, external_id, external_provider, customer_external_id,
                         status, total_cents, ordered_at, payload, created_at)
     values ($1, $2, 'nuvemshop', $3, 'paid', 100, now(), '{}'::jsonb, now() - interval '1 minute')`,
    [org, externalId, cliente],
  );
}

/** O `store/redact` falha neste pedido da loja até `consertarPedido`. */
async function quebrarPedido(org: string, externalId: string) {
  await pool.query(`
    create or replace function public.teste_quebra_pedido() returns trigger language plpgsql as $$
    begin raise exception 'pedido quebrado de proposito'; end $$`);
  await pool.query(
    `create trigger teste_quebra_pedido before update on public.orders for each row
     when (old.organization_id = '${org}'::uuid and old.external_id = '${externalId}')
     execute function public.teste_quebra_pedido()`,
  );
}

async function consertarPedido() {
  await pool.query("drop trigger if exists teste_quebra_pedido on public.orders");
}

/** Pedidos da Nuvemshop da organização que ainda não foram anonimizados. */
async function pedidosDaLojaVivos(org: string): Promise<number> {
  const { rows } = await pool.query(
    "select count(*)::int as n from orders where organization_id = $1 and external_provider = 'nuvemshop' and not is_anonymized",
    [org],
  );
  return rows[0].n as number;
}

/** Contato com o id da loja `cliente`, para o worker achá-lo pelo `external_customer_id`. */
async function contatoDaLoja(cliente: string, anonimizado = false) {
  const id = await contato(ORG, { anonimizado });
  await pool.query(
    `update contacts set source = 'nuvemshop', source_metadata = jsonb_build_object('nuvemshop_customer_id', $2::text)
      where id = $1`,
    [id, cliente],
  );
  return id;
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id, slug, legal_name, display_name)
     select o, 'reprocessa-' || o, 'Loja', 'Loja' from unnest($1::uuid[]) o`,
    [ORGS],
  );
  await pool.query("update organizations set country = 'PT' where id = $1", [ORG_PT]);
});

afterEach(async () => {
  await consertarContato();
  await consertarPedido();
  await pool.query("drop trigger if exists teste_outra_execucao on public.orders");
  h.antesDoPerfil = null;
  h.duranteOEnvio = null;
  h.depoisDeLer = null;
  h.antesDoEvento = null;
  h.audit.length = 0;
  await pool.query("drop trigger if exists teste_emit_falha on public.event_log");
});

afterAll(async () => {
  await pool.query("delete from orders where organization_id = any($1)", [ORGS]);
  await pool.query("delete from tenant_integrations where organization_id = any($1)", [ORGS]);
  await pool.query("delete from event_log where organization_id = any($1)", [ORGS]);
  await pool.query("delete from idempotency_keys where organization_id = any($1)", [ORGS]);
  await pool.query("delete from lgpd_requests where organization_id = any($1)", [ORGS]);
  await pool.query("delete from storage_redaction_queue where organization_id = any($1)", [ORGS]);
  await pool.query("delete from contacts where organization_id = any($1)", [ORGS]);
  await pool.query("delete from organizations where id = any($1)", [ORGS]);
  await pool.end();
});

describe("exclusão da loja: o pedido da loja que falhou por motivo passageiro", () => {
  it("a retentativa do evento tenta de novo o pedido que falhou; contatos e organização ficam", async () => {
    await contato(LOJA_RETENTA);
    await pedidoDaLoja("r1", "1", LOJA_RETENTA);
    await pedidoDaLoja("r2", "2", LOJA_RETENTA);
    const id = await pedidoLgpd({ org: LOJA_RETENTA, escopo: "tenant" });

    await quebrarPedido(LOJA_RETENTA, "r2");
    expect((await processLgpdRedact(evento(id, LOJA_RETENTA, "tenant"))).detail).toBe("partial_failure");
    expect(await lerPedido(id)).toMatchObject({ status: "pending_review", error_message: "partial_failure" });

    await consertarPedido();
    expect((await processLgpdRedact(evento(id, LOJA_RETENTA, "tenant"))).detail).toBe("tenant_completed");

    const { rows } = await pool.query(
      `select (select status from organizations where id = $1) as organizacao,
              (select count(*)::int from contacts where organization_id = $1 and not is_anonymized) as contatos`,
      [LOJA_RETENTA],
    );
    expect(rows[0]).toEqual({ organizacao: "active", contatos: 1 });
    expect(await pedidosDaLojaVivos(LOJA_RETENTA)).toBe(0);
    expect((await lerPedido(id)).status).toBe("completed");
  });

  it("esgotadas as tentativas, o pedido em revisão fica em revisão com o motivo real", async () => {
    const id = await pedidoLgpd({
      org: ORG,
      escopo: "tenant",
      status: "pending_review",
      attempts: 3,
      errorMessage: "partial_failure",
    });

    const r = await processLgpdRedact(evento(id, ORG, "tenant"));

    expect(r.detail).toBe("pending_review_aguarda_operador");
    expect(await lerPedido(id)).toMatchObject({ status: "pending_review", error_message: "partial_failure", attempts: 3 });
  });

  it("pedido da loja criado DEPOIS do pedido não é alcançado, e nenhum contato é tocado", async () => {
    const antigo = await contato(LOJA_SEGUIU);
    await pedidoDaLoja("s1", "1", LOJA_SEGUIU);
    const id = await pedidoLgpd({ org: LOJA_SEGUIU, escopo: "tenant" });
    // A loja foi reinstalada: um pedido novo, depois do pedido de exclusão.
    await pedidoDaLoja("s2", "2", LOJA_SEGUIU);
    await pool.query(
      `update orders set created_at = (select received_at from lgpd_requests where id = $2) + interval '1 minute'
        where organization_id = $1 and external_id = 's2'`,
      [LOJA_SEGUIU, id],
    );

    // E a reconectou: a credencial nova (OAuth depois do pedido) não é objeto dele.
    await pool.query(
      `insert into tenant_integrations (organization_id, provider, oauth_access_token_encrypted, status,
         store_metadata, webhook_secret_encrypted, last_sync_at)
       values ($1, 'nuvemshop', '\\xc0ffee'::bytea, 'healthy', '{"store_id":"123"}'::jsonb, '\\x5e'::bytea,
               (select received_at from lgpd_requests where id = $2) + interval '1 minute')`,
      [LOJA_SEGUIU, id],
    );

    // Reconexão depois da chegada aciona a trava de reinstalação recente (ela
    // tem teste próprio em `nuvemshop-loja-reinstalada-em-outra-org`). Aqui uma
    // pessoa já aprovou o pedido na revisão, e o que se mede é o corte por data.
    await pool.query(
      `update lgpd_requests set request_payload = request_payload || '{"aprovacao_manual": true}'::jsonb
        where id = $1`,
      [id],
    );

    expect((await processLgpdRedact(evento(id, LOJA_SEGUIU, "tenant"))).detail).toBe("tenant_completed");

    const { rows: conexao } = await pool.query(
      `select status, encode(oauth_access_token_encrypted, 'hex') as token
         from tenant_integrations where organization_id = $1`,
      [LOJA_SEGUIU],
    );
    expect(conexao).toEqual([{ status: "healthy", token: "c0ffee" }]);

    const { rows } = await pool.query(
      "select external_id, is_anonymized from orders where organization_id = $1 order by external_id",
      [LOJA_SEGUIU],
    );
    expect(rows).toEqual([
      { external_id: "s1", is_anonymized: true },
      { external_id: "s2", is_anonymized: false },
    ]);
    const { rows: ficha } = await pool.query("select is_anonymized from contacts where id = $1", [antigo]);
    expect(ficha[0]?.is_anonymized).toBe(false);
  });

  it("pedido preso em processamento além do teto vira 'failed' por max_attempts_exceeded, sem o contato do titular", async () => {
    const id = await pedidoLgpd({
      org: ORG,
      escopo: "contact",
      status: "processing",
      attempts: 3,
      cliente: "4040",
      payload: { customer: { id: 4040, email: "titular@exemplo.test" }, store_id: "123" },
    });

    const r = await processLgpdRedact(evento(id, ORG, "contact"));

    expect(r).toMatchObject({ status: "error", detail: "max_attempts_exceeded" });
    const pedido = await lerPedido(id);
    expect(pedido).toMatchObject({ status: "failed", error_message: "max_attempts_exceeded" });
    expect(pedido.request_payload?.["customer"]).toEqual({ id: 4040 });
  });
});

describe("reprocessar pelo operador (rota de aprovação)", () => {
  function post(id: string) {
    h.orgAtual = LOJA_REPROCESSA;
    const req = new NextRequest(`http://localhost/api/v1/lgpd/requests/${id}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
      body: JSON.stringify({ approved_reason: "contato consertado, refazer a passada" }),
    });
    return aprovar(req, { params: Promise.resolve({ id }) });
  }

  async function eventosDoPedido(id: string) {
    const { rows } = await pool.query(
      "select id, payload from event_log where entity_id = $1 and event_type = 'lgpd.redact_received'",
      [id],
    );
    return rows as Array<{ id: string; payload: Record<string, unknown> }>;
  }

  it("ponta a ponta: em revisão com as tentativas gastas, o reprocessar refaz a passada e a organização segue 'active'", async () => {
    await pedidoDaLoja("p1", "1", LOJA_REPROCESSA);
    await pedidoDaLoja("p2", "2", LOJA_REPROCESSA);
    const id = await pedidoLgpd({ org: LOJA_REPROCESSA, escopo: "tenant" });
    await quebrarPedido(LOJA_REPROCESSA, "p1");
    expect((await processLgpdRedact(evento(id, LOJA_REPROCESSA, "tenant"))).detail).toBe("partial_failure");
    await pool.query("update lgpd_requests set attempts = 3 where id = $1", [id]);
    await consertarPedido();

    const res = await post(id);

    expect(res.status, await res.clone().text()).toBe(200);
    expect(await lerPedido(id)).toMatchObject({ status: "processing", attempts: 0 });
    expect(h.audit).toContainEqual(
      expect.objectContaining({
        action: "lgpd.manually_approved",
        metadata: expect.objectContaining({ status_anterior: "pending_review" }),
      }),
    );
    const [emitido] = await eventosDoPedido(id);
    expect(emitido).toBeDefined();

    const r = await processLgpdRedact(evento(id, LOJA_REPROCESSA, "tenant", emitido!.payload));

    expect(r.detail).toBe("tenant_completed");
    expect((await lerPedido(id)).status).toBe("completed");
    expect(await pedidosDaLojaVivos(LOJA_REPROCESSA)).toBe(0);
    const { rows } = await pool.query("select status from organizations where id = $1", [LOJA_REPROCESSA]);
    expect(rows[0]?.status).toBe("active");
  });

  it("evento que não sai: o pedido volta à revisão com as tentativas de antes, 503, sem auditoria nem idempotência", async () => {
    const id = await pedidoLgpd({
      org: LOJA_REPROCESSA,
      escopo: "tenant",
      status: "pending_review",
      attempts: 3,
      errorMessage: "partial_failure",
    });
    await pool.query(`
      create or replace function public.teste_emit_falha() returns trigger language plpgsql as $$
      begin raise exception 'fila fora do ar de proposito'; end $$`);
    await pool.query(
      `create trigger teste_emit_falha before insert on public.event_log for each row
       when (new.entity_id = '${id}'::uuid) execute function public.teste_emit_falha()`,
    );

    expect((await post(id)).status).toBe(503);

    expect(await lerPedido(id)).toMatchObject({ status: "pending_review", attempts: 3, error_message: "partial_failure" });
    expect(h.audit.filter((a) => a.action === "lgpd.manually_approved")).toEqual([]);
    const { rows } = await pool.query("select count(*)::int as n from idempotency_keys where endpoint = $1", [
      `/api/v1/lgpd/requests/${id}/approve`,
    ]);
    expect(rows[0]?.n).toBe(0);
  });

  it("o evento automático antigo roda depois do reprocessar e esgota as tentativas: o pedido termina em revisão", async () => {
    const titular = await contato(LOJA_REPROCESSA);
    const id = await pedidoLgpd({
      org: LOJA_REPROCESSA,
      escopo: "contact",
      status: "pending_review",
      attempts: 3,
      contato: titular,
    });
    await quebrarContato(titular);

    expect((await post(id)).status).toBe(200);
    // O evento que já estava na fila, sem marca nenhuma de aprovação, ganha a corrida três vezes.
    for (let i = 0; i < 3; i++) await processLgpdRedact(evento(id, LOJA_REPROCESSA, "contact"));

    const pedido = await lerPedido(id);
    expect(pedido).toMatchObject({ status: "pending_review", attempts: 3 });
    expect(pedido.error_message).toContain("contato quebrado de proposito");
  });

  it("aprovado à mão e preso em 'processing' além do teto: volta à revisão, não vira 'failed'", async () => {
    const id = await pedidoLgpd({
      org: LOJA_REPROCESSA,
      escopo: "contact",
      status: "processing",
      attempts: 3,
      errorMessage: "queda no meio da passada",
      payload: { store_id: "123", aprovacao_manual: true },
    });

    await processLgpdRedact(evento(id, LOJA_REPROCESSA, "contact"));

    expect(await lerPedido(id)).toMatchObject({ status: "pending_review", error_message: "queda no meio da passada" });
  });

  it("evento que não sai depois de o worker já ter assumido o pedido: a volta não o puxa de volta", async () => {
    const id = await pedidoLgpd({ org: LOJA_REPROCESSA, escopo: "tenant", status: "pending_review", attempts: 3 });
    await pool.query(`
      create or replace function public.teste_emit_falha() returns trigger language plpgsql as $$
      begin raise exception 'fila fora do ar de proposito'; end $$`);
    await pool.query(
      `create trigger teste_emit_falha before insert on public.event_log for each row
       when (new.entity_id = '${id}'::uuid) execute function public.teste_emit_falha()`,
    );
    // O evento automático antigo assume o pedido entre a transição e o emit.
    h.antesDoEvento = async () => {
      await pool.query("update lgpd_requests set attempts = 1 where id = $1 and status = 'processing'", [id]);
    };

    expect((await post(id)).status).toBe(503);

    expect(await lerPedido(id)).toMatchObject({ status: "processing", attempts: 1 });
  });

  it("pedido concluído: 409, nada reaberto e nenhum evento", async () => {
    const id = await pedidoLgpd({ org: LOJA_REPROCESSA, escopo: "tenant", status: "completed" });

    expect((await post(id)).status).toBe(409);
    expect((await lerPedido(id)).status).toBe("completed");
    expect(await eventosDoPedido(id)).toEqual([]);
  });

  it("concluído entre a leitura e a gravação: a guarda de estado não o reabre", async () => {
    const id = await pedidoLgpd({ org: LOJA_REPROCESSA, escopo: "tenant", status: "pending_review" });
    h.antesDoPerfil = async () => {
      await pool.query("update lgpd_requests set status = 'completed' where id = $1", [id]);
    };

    expect((await post(id)).status).toBe(409);
    expect((await lerPedido(id)).status).toBe("completed");
    expect(await eventosDoPedido(id)).toEqual([]);
  });
});

describe("guardas de estado do worker: a execução atrasada não reescreve o pedido", () => {
  it("duas execuções que leram o mesmo pedido em 'processing': só uma o assume", async () => {
    const id = await pedidoLgpd({ org: ORG, escopo: "contact", status: "processing", cliente: "5100" });
    let leram = 0;
    let soltar!: () => void;
    const asDuasLeram = new Promise<void>((r) => (soltar = r));
    h.depoisDeLer = async () => {
      if (++leram === 2) soltar();
      await asDuasLeram;
    };

    const resultados = await Promise.all([
      processLgpdRedact(evento(id, ORG, "contact")),
      processLgpdRedact(evento(id, ORG, "contact")),
    ]);

    expect(resultados.map((r) => r.detail).sort()).toEqual(["pending_review_no_local_footprint", "status_changed"]);
    expect((await lerPedido(id)).attempts).toBe(1);
  });

  it("aprovado à mão e esgotado por exceção: volta à revisão com o motivo, não vira 'failed'", async () => {
    const titular = await contato(ORG);
    const id = await pedidoLgpd({
      org: ORG,
      escopo: "contact",
      status: "processing",
      attempts: 2,
      contato: titular,
      payload: { store_id: "123", aprovacao_manual: true },
    });
    await quebrarContato(titular);

    const r = await processLgpdRedact(evento(id, ORG, "contact"));

    expect(r.detail).toBe("redact_failed_terminal");
    const pedido = await lerPedido(id);
    expect(pedido.status).toBe("pending_review");
    expect(pedido.error_message).toContain("contato quebrado de proposito");
  });

  it("contato já anonimizado: o pedido que outra execução fechou como 'failed' não vira 'completed'", async () => {
    await contatoDaLoja("5001", true);
    await pedidoDaLoja("g-5001", "5001");
    const id = await pedidoLgpd({ org: ORG, escopo: "contact", cliente: "5001" });
    await outraExecucaoMuda("g-5001", id, "failed");

    await processLgpdRedact(evento(id, ORG, "contact"));

    expect((await lerPedido(id)).status).toBe("failed");
  });

  it("cascata concluída: o pedido que outra execução fechou como 'failed' não vira 'completed'", async () => {
    await contatoDaLoja("5002");
    await pedidoDaLoja("g-5002", "5002");
    const id = await pedidoLgpd({ org: ORG, escopo: "contact", cliente: "5002" });
    await outraExecucaoMuda("g-5002", id, "failed");

    await processLgpdRedact(evento(id, ORG, "contact"));

    expect((await lerPedido(id)).status).toBe("failed");
  });

  it("cascata que falha: o pedido que outra execução concluiu não volta a 'received'", async () => {
    const titular = await contatoDaLoja("5003");
    await pedidoDaLoja("g-5003", "5003");
    const id = await pedidoLgpd({ org: ORG, escopo: "contact", cliente: "5003" });
    await outraExecucaoMuda("g-5003", id, "completed");
    await quebrarContato(titular);

    const r = await processLgpdRedact(evento(id, ORG, "contact"));

    expect(r.detail).toBe("redact_failed_will_retry");
    expect((await lerPedido(id)).status).toBe("completed");
  });

  it("art12 e last_alarm_at gravados no meio da passada sobrevivem ao fechamento", async () => {
    await contatoDaLoja("5004");
    await pedidoDaLoja("g-5004", "5004");
    const id = await pedidoLgpd({
      org: ORG,
      escopo: "contact",
      cliente: "5004",
      payload: { customer: { id: 5004, email: "titular@exemplo.test" }, store_id: "123" },
    });
    await outraExecucaoMuda("g-5004", id, "processing", {
      art12: { kind: "extension" },
      last_alarm_at: "2026-12-10T00:00:00.000Z",
    });

    expect((await processLgpdRedact(evento(id, ORG, "contact"))).detail).toBe("completed");

    const pedido = await lerPedido(id);
    expect(pedido.status).toBe("completed");
    expect(pedido.request_payload).toMatchObject({
      customer: { id: 5004 },
      art12: { kind: "extension" },
      last_alarm_at: "2026-12-10T00:00:00.000Z",
    });
  });
});

describe("alarme de SLA", () => {
  it("o pedido que o worker fechou no meio do alarme não recebe de volta o payload lido", async () => {
    const id = await pedidoLgpd({
      org: ORG,
      escopo: "contact",
      status: "completed",
      payload: { customer: { id: 7001 }, store_id: "123" },
    });
    // O que o alarme leu ANTES de o worker fechar e limpar o pedido.
    const lido = {
      id,
      organization_id: ORG,
      request_type: "redact",
      status: "received",
      attempts: 0,
      received_at: RECEBIDO,
      due_at: DUE,
      request_payload: { customer: { id: 7001, email: "titular@exemplo.test" }, store_id: "123" },
    } as unknown as LgpdRequest;

    await triggerSlaAlarm({
      request: lido,
      threshold: "redact_d10",
      marca: { nome: "CRM", accent: "#000000", accentFg: "#ffffff" } as never,
      country: null,
    });

    const pedido = await lerPedido(id);
    expect(pedido.request_payload).toEqual({ customer: { id: 7001 }, store_id: "123" });
  });
});

describe("aviso do art. 12.º: a gravação do marcador depois do envio", () => {
  function post(id: string) {
    h.orgAtual = ORG_PT;
    const req = new NextRequest(`http://localhost/api/v1/lgpd/requests/${id}/art12`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "refusal", reason: "a terceira pessoa envolvida ainda não respondeu" }),
    });
    return avisarArt12(req, { params: Promise.resolve({ id }) });
  }

  const comEmail = { customer: { id: 8001 }, store_id: "123", email: "titular@exemplo.test" };

  it("o worker só assumiu o pedido no meio do envio: o marcador fica, e o titular não recebe de novo", async () => {
    const id = await pedidoLgpd({ org: ORG_PT, escopo: "contact", payload: comEmail });
    h.duranteOEnvio = async () => {
      await pool.query("update lgpd_requests set status = 'processing' where id = $1", [id]);
    };

    expect((await post(id)).status).toBe(200);
    expect((await lerPedido(id)).request_payload?.["art12"]).toMatchObject({ kind: "refusal" });

    const antes = h.enviados;
    expect(await (await post(id)).json()).toMatchObject({ data: { duplicate: true } });
    expect(h.enviados).toBe(antes);
  });

  it("o worker fechou o pedido no meio do envio: 409, e o payload limpo não volta a ter o contato", async () => {
    const id = await pedidoLgpd({ org: ORG_PT, escopo: "contact", payload: comEmail });
    h.duranteOEnvio = async () => {
      await pool.query(
        `update lgpd_requests set status = 'completed', request_payload = '{"customer":{"id":8001},"store_id":"123"}'::jsonb
          where id = $1`,
        [id],
      );
    };

    expect((await post(id)).status).toBe(409);
    expect((await lerPedido(id)).request_payload).toEqual({ customer: { id: 8001 }, store_id: "123" });
    expect(h.audit).toContainEqual(
      expect.objectContaining({
        action: "lgpd.art12_notice_sent",
        metadata: expect.objectContaining({ marcador_gravado: false }),
      }),
    );
  });
});
