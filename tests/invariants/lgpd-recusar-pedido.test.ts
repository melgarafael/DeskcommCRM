/**
 * A recusa de um pedido LGPD (#6680): `POST /api/v1/lgpd/requests/[id]/refuse`.
 *
 * Rota, worker e banco são os reais (baseline efêmero); o `pgComoSupabase`
 * troca só o transporte, e `requireRole` aplica o ranking de papéis de verdade
 * sobre o papel da vez — se a rota passar a pedir `manager`, o caso do manager
 * fica verde no 200 e este arquivo reprova.
 *
 * Duas organizações: a da sessão (ORG) e a vizinha (VIZINHA), que nunca é
 * alcançada pelo id do pedido dela.
 */
import { createHash, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

const RANK = { viewer: 1, agent: 2, manager: 3, admin: 4 } as const;
type Papel = keyof typeof RANK;

const h = vi.hoisted(() => ({
  audit: [] as Array<{ action: string; organizationId?: string; metadata?: Record<string, unknown> }>,
  enviados: [] as Array<{ to: string; subject: string; html: string; text: string }>,
  falharEnvio: false,
  /** O roteador sem nenhum transporte (sem RESEND_API_KEY nem SMTP_HOST): a instalação nova. */
  semTransporte: false,
  orgAtual: "",
  papel: "admin" as "viewer" | "agent" | "manager" | "admin",
  /** Roda depois de cada leitura do pedido pelo worker: a janela entre a leitura e o claim. */
  depoisDeLer: null as null | (() => Promise<void>),
  /**
   * Roda uma vez, logo antes do UPDATE que grava a recusa: a janela entre a
   * leitura do pedido pela rota e a gravação (ex.: a `/art12` gravando o marcador).
   */
  antesDeGravarARecusa: null as null | (() => Promise<void>),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/lgpd/repository", async (orig) => {
  const real = await orig<typeof import("@/lib/lgpd/repository")>();
  return {
    ...real,
    findLgpdRequest: vi.fn(async (...args: Parameters<typeof real.findLgpdRequest>) => {
      const lido = await real.findLgpdRequest(...args);
      const gancho = h.depoisDeLer;
      h.depoisDeLer = null;
      if (gancho) await gancho();
      return lido;
    }),
  };
});
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (a: { action: string; metadata?: Record<string, unknown> }) => {
    h.audit.push(a);
  }),
}));
vi.mock("@/lib/email/roteador", () => ({
  sendEmail: vi.fn(async (email: { to: string; subject: string; html: string; text: string }) => {
    if (h.semTransporte) return { ok: false, error: "not_configured" };
    if (h.falharEnvio) return { ok: false, error: "smtp_failed", details: "recusa de teste" };
    h.enviados.push(email);
    return { ok: true, id: "m1" };
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", async () => {
  const { fail } = await import("@/lib/api/wrappers");
  return {
    requireRole: vi.fn(async (minimo: Papel) =>
      RANK[h.papel] >= RANK[minimo]
        ? {
            ok: true,
            user: { id: "u1", email: "ana@loja.test", full_name: "Ana", idioma: "pt-BR" },
            org: { orgId: h.orgAtual, role: h.papel },
          }
        : { ok: false, response: fail("forbidden", "Sem permissão.", 403) },
    ),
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
// O transporte do adaptador é só `pool.query`; aqui ele ganha o gancho da janela
// entre a leitura da rota e o UPDATE da recusa (o que marca `completed_at`).
const poolComGancho = new Proxy(pool, {
  get(alvo, prop, receptor) {
    if (prop !== "query") return Reflect.get(alvo, prop, receptor);
    return async (texto: string, valores?: unknown[]) => {
      const gancho = h.antesDeGravarARecusa;
      if (gancho && texto.startsWith('update public."lgpd_requests"') && texto.includes('"completed_at"')) {
        h.antesDeGravarARecusa = null;
        await gancho();
      }
      return alvo.query(texto, valores);
    };
  },
});
const database = pgComoSupabase(poolComGancho);

import type { EventRow } from "@/lib/event-log/dispatcher";
import { POST as recusar } from "@/app/api/v1/lgpd/requests/[id]/refuse/route";
import { POST as aprovar } from "@/app/api/v1/lgpd/requests/[id]/approve/route";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";
import { processLgpdExport } from "@/workers/lgpd-export-worker";
import { podeSerRecusado } from "@/lib/lgpd/types";

const ORG = "97810000-0000-4000-8000-000000000001";
const VIZINHA = "97810000-0000-4000-8000-000000000002";
/** A loja do cenário da 2ª revisão: só ela tem pedidos da Nuvemshop. */
const LOJA = "97810000-0000-4000-8000-000000000003";
/** Organização fora do Brasil (PT): recebe o aviso do art. 12.º; a ORG (Brasil), o da LGPD (#6739). */
const FORA = "97810000-0000-4000-8000-000000000004";
const ORGS = [ORG, VIZINHA, LOJA, FORA];
const MOTIVO = "Não é cliente desta empresa: a loja foi reinstalada em outra conta.";

async function pedido(campos: {
  org?: string;
  tipo?: "data_request" | "redact" | "store_redact";
  status?: string;
  attempts?: number;
  errorMessage?: string | null;
  execucaoIniciadaEm?: string | null;
  contato?: string | null;
  payload?: Record<string, unknown>;
}): Promise<string> {
  const id = randomUUID();
  const tipo = campos.tipo ?? "redact";
  await pool.query(
    `insert into lgpd_requests
       (id, organization_id, request_type, source, contact_id, status, attempts, error_message,
        execucao_iniciada_em, received_at, due_at, request_payload, scope)
     values ($1, $2, $3, 'nuvemshop', $4, $5, $6, $7, $10, now(), now() + interval '15 days', $9::jsonb, $8)`,
    [
      id,
      campos.org ?? ORG,
      tipo,
      campos.contato ?? null,
      campos.status ?? "received",
      campos.attempts ?? 0,
      campos.errorMessage ?? null,
      tipo === "store_redact" ? "tenant" : "contact",
      JSON.stringify(campos.payload ?? {}),
      campos.execucaoIniciadaEm ?? null,
    ],
  );
  return id;
}

async function pedidoDaLoja(externalId: string) {
  await pool.query(
    `insert into orders (organization_id, external_id, external_provider, customer_external_id,
                         status, total_cents, ordered_at, payload, created_at)
     values ($1, $2, 'nuvemshop', $2, 'paid', 100, now(), '{}'::jsonb, now() - interval '1 minute')`,
    [LOJA, externalId],
  );
}

/** A loja foi liberada para outra organização há pouco: é o que arma a trava da reinstalação. */
async function lojaLiberadaHaPouco(loja: string) {
  await pool.query(
    `insert into public.api_audit_log (organization_id, action, resource_type, metadata, bypassed_rls, created_at)
     values ($1, 'nuvemshop.store_released_to_other_org', 'tenant_integration', $2::jsonb, true, now() - interval '1 day')`,
    [VIZINHA, JSON.stringify({ store_id: loja })],
  );
}

function eventoAutomatico(org: string, id: string, escopo: "contact" | "tenant"): EventRow {
  return {
    id: randomUUID(),
    organization_id: org,
    event_type: "lgpd.redact_received",
    entity_kind: "lgpd_request",
    entity_id: id,
    payload: { request_id: id, scope: escopo },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  } as unknown as EventRow;
}

async function lerPedido(id: string) {
  const { rows } = await pool.query("select status, completed_at from lgpd_requests where id = $1", [id]);
  return rows[0] as { status: string; completed_at: Date | null };
}

function chamar(id: string, corpo: unknown = { refused_reason: MOTIVO }) {
  return recusar(
    new NextRequest(`http://localhost/api/v1/lgpd/requests/${id}/refuse`, {
      method: "POST",
      body: JSON.stringify(corpo),
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id, slug, legal_name, display_name)
     select o, 'recusa-' || o, 'Loja', 'Loja' from unnest($1::uuid[]) o`,
    [ORGS],
  );
  await pool.query("update organizations set country = 'PT' where id = $1", [FORA]);
});

afterEach(() => {
  h.depoisDeLer = null;
  h.antesDeGravarARecusa = null;
  h.audit.length = 0;
  h.enviados.length = 0;
  h.falharEnvio = false;
  h.semTransporte = false;
  h.orgAtual = ORG;
  h.papel = "admin";
});

afterAll(async () => {
  await pool.query("drop trigger if exists teste_emit_falha on public.event_log");
  await pool.query("drop trigger if exists teste_quebra_pedido on public.orders");
  await pool.query("delete from orders where organization_id = any($1)", [ORGS]);
  await pool.query("delete from event_log where organization_id = any($1)", [ORGS]);
  await pool.query("delete from idempotency_keys where organization_id = any($1)", [ORGS]);
  await pool.query("delete from lgpd_requests where organization_id = any($1)", [ORGS]);
  await pool.query("delete from contacts where organization_id = any($1)", [ORGS]);
  await pool.query("delete from organizations where id = any($1)", [ORGS]);
  await pool.end();
});

describe("POST /lgpd/requests/[id]/refuse (#6680)", () => {
  it.each(["viewer", "agent", "manager"] as const)("%s toma 403 e o pedido não muda", async (papel) => {
    h.orgAtual = ORG;
    h.papel = papel;
    const id = await pedido({});
    expect((await chamar(id)).status).toBe(403);
    expect((await lerPedido(id)).status).toBe("received");
    expect(h.audit).toEqual([]);
  });

  it("admin recusa: o pedido vira refused, encerrado, e a auditoria leva o motivo", async () => {
    h.orgAtual = ORG;
    const id = await pedido({ tipo: "data_request" });
    const res = await chamar(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { request_id: id, status: "refused" } });
    const lido = await lerPedido(id);
    expect(lido.status).toBe("refused");
    expect(lido.completed_at).not.toBeNull();
    expect(h.audit.filter((a) => a.action === "lgpd.request_refused")).toEqual([
      expect.objectContaining({
        action: "lgpd.request_refused",
        organizationId: ORG,
        metadata: expect.objectContaining({ refused_reason: MOTIVO, status_anterior: "received" }),
      }),
    ]);
  });

  it.each(["data_request", "redact", "store_redact"] as const)(
    "%s recebido e nunca processado (attempts = 0) é recusado: 200",
    async (tipo) => {
      h.orgAtual = ORG;
      const id = await pedido({ tipo, payload: { store_id: "x" } });
      expect((await chamar(id)).status).toBe(200);
      expect((await lerPedido(id)).status).toBe("refused");
    },
  );

  it("o pedido de OUTRA organização não é encontrado e não muda", async () => {
    h.orgAtual = ORG;
    const daVizinha = await pedido({ org: VIZINHA });
    expect((await chamar(daVizinha)).status).toBe(404);
    expect((await lerPedido(daVizinha)).status).toBe("received");
    expect(h.audit).toEqual([]);
  });

  it.each([
    ["concluído", { status: "completed" }],
    ["em processamento", { status: "processing", attempts: 1 }],
    ["recebido depois de uma passada que falhou", { status: "received", attempts: 1 }],
    ["em revisão depois de executar em parte", { status: "pending_review", attempts: 1, errorMessage: "no_local_footprint" }],
    ["já recusado", { status: "refused" }],
    [
      "store/redact retido pela trava depois de uma passada que executou",
      {
        status: "pending_review",
        attempts: 1,
        tipo: "store_redact",
        errorMessage: "store_redact_reinstalacao_recente",
        // A passada cruzou a trava e chegou a iniciar efeitos: o worker
        // gravou a marca antes do primeiro deles.
        execucaoIniciadaEm: "2026-12-20T12:00:00.000Z",
      },
    ],
    [
      "store/redact retido pela trava com a marca nula depois de mais de uma passada",
      {
        status: "pending_review",
        attempts: 2,
        tipo: "store_redact",
        errorMessage: "store_redact_reinstalacao_recente",
        // A marca nula só prova o que fez o worker que a conhece: com mais de
        // uma passada, a recusa pelo ramo da trava não decide.
        execucaoIniciadaEm: null,
      },
    ],
    [
      "aprovado à mão que voltou à revisão com o motivo velho da trava",
      {
        status: "pending_review",
        attempts: 3,
        tipo: "store_redact",
        errorMessage: "store_redact_reinstalacao_recente",
        payload: { aprovacao_manual: true },
      },
    ],
  ] as const)("pedido %s dá 409 e não muda", async (_nome, campos) => {
    h.orgAtual = ORG;
    const id = await pedido(campos);
    expect((await chamar(id)).status).toBe(409);
    expect((await lerPedido(id)).status).toBe(campos.status);
    expect(h.audit).toEqual([]);
  });

  it("o botão da tela (podeSerRecusado) aceita o ramo da trava só com uma passada", () => {
    const trava = {
      status: "pending_review",
      request_type: "store_redact",
      error_message: "store_redact_reinstalacao_recente",
      execucao_iniciada_em: null,
      request_payload: {},
    };
    expect(podeSerRecusado({ ...trava, attempts: 1 })).toBe(true);
    expect(podeSerRecusado({ ...trava, attempts: 2 })).toBe(false);
  });

  it.each([
    [
      "a marca de execução aparece",
      "update lgpd_requests set execucao_iniciada_em = now() where id = $1",
    ],
    [
      "outra passada soma uma tentativa",
      "update lgpd_requests set attempts = attempts + 1 where id = $1",
    ],
    [
      "aprovacao_manual aparece no payload",
      `update lgpd_requests
          set request_payload = request_payload || '{"aprovacao_manual": true}'::jsonb
        where id = $1`,
    ],
  ])(
    "pending_review da trava: se %s entre a leitura e a recusa, o where do banco barra (409)",
    async (_nome, sql) => {
      h.orgAtual = ORG;
      const id = await pedido({
        tipo: "store_redact",
        status: "pending_review",
        attempts: 1,
        errorMessage: "store_redact_reinstalacao_recente",
        payload: { store_id: "loja-corrida-recusa" },
      });
      h.antesDeGravarARecusa = async () => {
        await pool.query(sql, [id]);
      };

      const res = await chamar(id);

      expect(h.antesDeGravarARecusa, "o gancho rodou").toBeNull();
      expect(res.status).toBe(409);
      expect((await lerPedido(id)).status).toBe("pending_review");
      expect(h.audit).toEqual([]);
    },
  );

  it.each([
    ["sem motivo", {}],
    ["motivo curto", { refused_reason: "não é" }],
    ["motivo só de espaços", { refused_reason: "            " }],
  ])("%s dá 422 e não muda", async (_nome, corpo) => {
    h.orgAtual = ORG;
    const id = await pedido({});
    expect((await chamar(id, corpo)).status).toBe(422);
    expect((await lerPedido(id)).status).toBe("received");
  });

  it("o evento que já estava na fila não anonimiza o pedido recusado", async () => {
    h.orgAtual = ORG;
    const contato = randomUUID();
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number)
       values ($1, $2, 'Titular', 'Titular', '+5511999990001')`,
      [contato, ORG],
    );
    const id = await pedido({ contato });
    expect((await chamar(id)).status).toBe(200);

    const r = await processLgpdRedact({
      id: randomUUID(),
      organization_id: ORG,
      event_type: "lgpd.redact_received",
      entity_kind: "lgpd_request",
      entity_id: id,
      payload: { request_id: id, scope: "contact" },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    } as unknown as EventRow);

    expect(r.detail).toBe("refused");
    expect((await lerPedido(id)).status).toBe("refused");
    const { rows } = await pool.query("select name, is_anonymized from contacts where id = $1", [contato]);
    expect(rows[0]).toEqual({ name: "Titular", is_anonymized: false });
  });

  it("aprovação cujo evento não sai devolve o pedido sem a marca: recusável, e o evento automático para na trava", async () => {
    h.orgAtual = ORG;
    const loja = "loja-9781";
    await lojaLiberadaHaPouco(loja);
    const recusavel = await pedido({ tipo: "store_redact", payload: { store_id: loja } });
    const naFila = await pedido({ tipo: "store_redact", payload: { store_id: loja } });
    await pool.query(`
      create or replace function public.teste_emit_falha() returns trigger language plpgsql as $$
      begin raise exception 'fila fora do ar de proposito'; end $$`);
    await pool.query(
      `create trigger teste_emit_falha before insert on public.event_log for each row
       when (new.organization_id = '${ORG}'::uuid) execute function public.teste_emit_falha()`,
    );
    for (const id of [recusavel, naFila]) {
      const res = await aprovar(
        new NextRequest(`http://localhost/api/v1/lgpd/requests/${id}/approve`, {
          method: "POST",
          headers: { "Idempotency-Key": randomUUID() },
          body: JSON.stringify({ approved_reason: "Conferido com a loja, pode seguir." }),
        }),
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(503);
    }
    await pool.query("drop trigger if exists teste_emit_falha on public.event_log");

    // 1. A marca da aprovação não ficou gravada.
    const { rows } = await pool.query(
      "select status, attempts, error_message, request_payload from lgpd_requests where id = any($1) order by id",
      [[recusavel, naFila]],
    );
    for (const linha of rows) {
      expect(linha).toEqual({ status: "received", attempts: 0, error_message: null, request_payload: { store_id: loja } });
    }

    // 2. O evento automático que estava na fila continua parado na trava.
    expect((await processLgpdRedact(eventoAutomatico(ORG, naFila, "tenant"))).detail).toBe(
      "pending_review_store_redact_reinstalacao_recente",
    );

    // 3. E o outro segue recusável.
    h.audit.length = 0;
    expect((await chamar(recusavel)).status).toBe(200);
    expect((await lerPedido(recusavel)).status).toBe("refused");
  });

  it("trava na 1ª passada (nada executou): worker para, recusa responde 200 e o pedido vira refused", async () => {
    h.orgAtual = ORG;
    const loja = "loja-9781-trava-primeira-passada";
    await lojaLiberadaHaPouco(loja);
    const id = await pedido({ tipo: "store_redact", payload: { store_id: loja } });

    // 1ª passada: o claim soma 1 a `attempts`, a trava segura antes de
    // qualquer efeito e o pedido vai a pending_review sem gravar a marca.
    expect((await processLgpdRedact(eventoAutomatico(ORG, id, "tenant"))).detail).toBe(
      "pending_review_store_redact_reinstalacao_recente",
    );
    const { rows: depoisDaTrava } = await pool.query(
      "select status, attempts, error_message, execucao_iniciada_em from lgpd_requests where id = $1",
      [id],
    );
    expect(depoisDaTrava[0]).toEqual({
      status: "pending_review",
      attempts: 1,
      error_message: "store_redact_reinstalacao_recente",
      execucao_iniciada_em: null,
    });

    // Nada executou de verdade: a recusa é aceita, mesmo com o motivo da trava.
    const res = await chamar(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { request_id: id, status: "refused" } });
    const { rows: depoisDaRecusa } = await pool.query(
      "select status, completed_at, execucao_iniciada_em from lgpd_requests where id = $1",
      [id],
    );
    expect(depoisDaRecusa[0]).toMatchObject({ status: "refused", execucao_iniciada_em: null });
    expect(depoisDaRecusa[0]!.completed_at).not.toBeNull();
    expect(h.audit.filter((a) => a.action === "lgpd.request_refused")).toEqual([
      expect.objectContaining({
        action: "lgpd.request_refused",
        organizationId: ORG,
        metadata: expect.objectContaining({
          refused_reason: MOTIVO,
          request_type: "store_redact",
          status_anterior: "pending_review",
        }),
      }),
    ]);
  });

  it("2ª revisão: 1ª passada executa em parte, o retry cai na trava, e a recusa dá 409", async () => {
    h.orgAtual = LOJA;
    const loja = "loja-9781-parcial";
    await pedidoDaLoja("p1");
    await pedidoDaLoja("p2");
    const id = await pedido({ org: LOJA, tipo: "store_redact", payload: { store_id: loja } });

    // 1ª passada: o pedido p2 quebra; p1 é anonimizado e a passada termina parcial.
    await pool.query(`
      create or replace function public.teste_quebra_pedido() returns trigger language plpgsql as $$
      begin raise exception 'pedido quebrado de proposito'; end $$`);
    await pool.query(
      `create trigger teste_quebra_pedido before update on public.orders for each row
       when (old.organization_id = '${LOJA}'::uuid and old.external_id = 'p2')
       execute function public.teste_quebra_pedido()`,
    );
    expect((await processLgpdRedact(eventoAutomatico(LOJA, id, "tenant"))).detail).toBe("partial_failure");
    await pool.query("drop trigger if exists teste_quebra_pedido on public.orders");

    // O retry cai na trava da reinstalação e sobrescreve o motivo e o resultado.
    await lojaLiberadaHaPouco(loja);
    expect((await processLgpdRedact(eventoAutomatico(LOJA, id, "tenant"))).detail).toBe(
      "pending_review_store_redact_reinstalacao_recente",
    );
    const { rows: antes } = await pool.query(
      "select status, attempts, error_message, execucao_iniciada_em from lgpd_requests where id = $1",
      [id],
    );
    expect(antes[0]).toEqual({
      status: "pending_review",
      attempts: 2,
      error_message: "store_redact_reinstalacao_recente",
      // A 1ª passada cruzou a trava e gravou a marca antes de executar; o
      // retry que cai na trava NÃO a apaga (é o fato que separa os dois casos).
      execucao_iniciada_em: expect.any(Date),
    });

    // A recusa não passa: uma passada já executou (p1 está anonimizado).
    expect((await chamar(id)).status).toBe(409);
    expect((await lerPedido(id)).status).toBe("pending_review");
    const { rows: pedidos } = await pool.query(
      "select external_id, is_anonymized from orders where organization_id = $1 order by external_id",
      [LOJA],
    );
    expect(pedidos).toEqual([
      { external_id: "p1", is_anonymized: true },
      { external_id: "p2", is_anonymized: false },
    ]);
  });

  it("a recusa que cai entre a leitura e o claim da exportação não é reaberta: o dado não sai", async () => {
    h.orgAtual = ORG;
    const id = await pedido({ tipo: "data_request" });
    // A recusa chega depois de o worker ler o pedido `received` e antes do claim.
    h.depoisDeLer = async () => {
      await pool.query("update lgpd_requests set status = 'refused', completed_at = now() where id = $1", [id]);
    };

    const r = await processLgpdExport({
      id: randomUUID(),
      organization_id: ORG,
      event_type: "lgpd.data_request_received",
      entity_kind: "lgpd_request",
      entity_id: id,
      payload: { request_id: id, manually_approved: true, approved_by: "u1" },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    } as unknown as EventRow);

    expect(r.status).toBe("skipped");
    const { rows } = await pool.query(
      "select status, attempts, export_claimed_at from lgpd_requests where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({ status: "refused", attempts: 0, export_claimed_at: null });
  });

  // ─── #6739: o titular é avisado da recusa, com o motivo ───────────────────
  it("fora do Brasil: recusa avisa o titular, audita o envio e grava o marcador", async () => {
    h.orgAtual = FORA;
    const contato = randomUUID();
    const email = "titular@exemplo.test";
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number, email)
       values ($1, $2, 'Titular', 'Titular', '+5511999990002', $3)`,
      [contato, FORA, email],
    );
    const id = await pedido({ org: FORA, contato, tipo: "redact" });

    const res = await chamar(id);

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: { enviado?: boolean } } };
    expect(corpo.data.aviso).toMatchObject({ enviado: true, marcador_gravado: true });
    expect((await lerPedido(id)).status).toBe("refused");

    expect(h.enviados).toHaveLength(1);
    const enviado = h.enviados[0]!;
    expect(enviado.to).toBe(email);
    expect(enviado.subject).toContain("não foi atendido");
    expect(enviado.text).toContain(MOTIVO);

    const hash = createHash("sha256").update(MOTIVO).digest("hex").slice(0, 12);
    const avisos = h.audit.filter((a) => a.action === "lgpd.refusal_notice_sent");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.organizationId).toBe(FORA);
    expect(avisos[0]!.metadata).toMatchObject({
      motivo_hash: hash,
      request_type: "redact",
      lei: "rgpd",
      dentro_do_prazo: true,
      marcador_gravado: true,
    });
    expect(JSON.stringify(avisos[0]!.metadata), "o motivo não vai cru na auditoria do aviso").not.toContain(
      MOTIVO,
    );

    const { rows } = await pool.query("select request_payload from lgpd_requests where id = $1", [id]);
    expect(rows[0].request_payload).toMatchObject({
      aviso_recusa: { desfecho: "recusa", motivo_hash: hash },
    });
  });

  it("fora do Brasil: pedido sem contato do titular recusa 200 sem envio e audita a ausência", async () => {
    h.orgAtual = FORA;
    const id = await pedido({ org: FORA, tipo: "store_redact", payload: { store_id: "x" } });

    const res = await chamar(id);

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: Record<string, unknown> } };
    expect(corpo.data.aviso).toMatchObject({ enviado: false, causa: "sem_email" });
    expect(h.enviados).toHaveLength(0);
    expect((await lerPedido(id)).status).toBe("refused");

    const ausencia = h.audit.filter((a) => a.action === "lgpd.refusal_notice_not_sent");
    expect(ausencia).toHaveLength(1);
    expect(ausencia[0]!.metadata).toMatchObject({ causa: "sem_email", request_type: "store_redact" });
    expect(JSON.stringify(ausencia[0]!.metadata)).not.toContain(MOTIVO);
  });

  it("falha no envio não desfaz a recusa: responde 200 com o estado e audita a falha", async () => {
    h.orgAtual = FORA;
    h.falharEnvio = true;
    const contato = randomUUID();
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number, email)
       values ($1, $2, 'Titular', 'Titular', '+5511999990003', 'titular.falha@exemplo.test')`,
      [contato, FORA],
    );
    const id = await pedido({ org: FORA, contato });

    const res = await chamar(id);

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: Record<string, unknown> } };
    expect(corpo.data.aviso).toMatchObject({ enviado: false, causa: "falha_envio" });
    expect((await lerPedido(id)).status).toBe("refused");
    const falhas = h.audit.filter((a) => a.action === "lgpd.refusal_notice_not_sent");
    expect(falhas).toHaveLength(1);
    expect(falhas[0]!.metadata).toMatchObject({ causa: "falha_envio" });
  });

  it("sem e-mail configurado na instalação: recusa 200 com causa email_nao_configurado", async () => {
    h.orgAtual = FORA;
    h.semTransporte = true;
    const contato = randomUUID();
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number, email)
       values ($1, $2, 'Titular', 'Titular', '+5511999990005', 'titular.sem.smtp@exemplo.test')`,
      [contato, FORA],
    );
    const id = await pedido({ org: FORA, contato });

    const res = await chamar(id);

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: Record<string, unknown> } };
    expect(corpo.data.aviso).toMatchObject({ enviado: false, causa: "email_nao_configurado" });
    expect((await lerPedido(id)).status).toBe("refused");
    const ausencia = h.audit.filter((a) => a.action === "lgpd.refusal_notice_not_sent");
    expect(ausencia).toHaveLength(1);
    expect(ausencia[0]!.metadata).toMatchObject({ causa: "email_nao_configurado" });
    expect(JSON.stringify(ausencia[0]!.metadata)).not.toContain(MOTIVO);
  });

  it("aviso de recusa já mandado pela rota /art12: a recusa não manda o segundo e-mail", async () => {
    h.orgAtual = FORA;
    const contato = randomUUID();
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number, email)
       values ($1, $2, 'Titular', 'Titular', '+5511999990006', 'titular.avisado@exemplo.test')`,
      [contato, FORA],
    );
    // O marcador que a /art12 grava ao avisar a recusa; o pedido segue `received`.
    const id = await pedido({
      org: FORA,
      contato,
      payload: { art12: { kind: "refusal", avisados: ["refusal"] } },
    });

    const res = await chamar(id);

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: Record<string, unknown> } };
    expect(corpo.data.aviso).toMatchObject({ enviado: false, causa: "ja_avisado" });
    expect(h.enviados, "segundo e-mail de recusa ao titular").toHaveLength(0);
    expect((await lerPedido(id)).status).toBe("refused");
    const hash = createHash("sha256").update(MOTIVO).digest("hex").slice(0, 12);
    const ausencia = h.audit.filter((a) => a.action === "lgpd.refusal_notice_not_sent");
    expect(ausencia).toHaveLength(1);
    expect(ausencia[0]!.metadata).toMatchObject({ causa: "ja_avisado", motivo_hash: hash });
    expect(h.audit.filter((a) => a.action === "lgpd.refusal_notice_sent")).toHaveLength(0);
  });

  it("recusou e depois prorrogou pela /art12 (kind extension, recusa só em avisados): sem segundo e-mail", async () => {
    h.orgAtual = FORA;
    const contato = randomUUID();
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number, email)
       values ($1, $2, 'Titular', 'Titular', '+5511999990007', 'titular.prorrogado@exemplo.test')`,
      [contato, FORA],
    );
    const id = await pedido({
      org: FORA,
      contato,
      payload: { art12: { kind: "extension", avisados: ["refusal"] } },
    });

    const res = await chamar(id);

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: Record<string, unknown> } };
    expect(corpo.data.aviso).toMatchObject({ enviado: false, causa: "ja_avisado" });
    expect(h.enviados, "segundo e-mail de recusa ao titular").toHaveLength(0);
  });

  it("a /art12 avisa a recusa entre a leitura e a gravação: vale o payload da gravação, sem segundo e-mail", async () => {
    h.orgAtual = FORA;
    const contato = randomUUID();
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number, email)
       values ($1, $2, 'Titular', 'Titular', '+5511999990008', 'titular.corrida@exemplo.test')`,
      [contato, FORA],
    );
    const id = await pedido({ org: FORA, contato });
    h.antesDeGravarARecusa = async () => {
      await pool.query(
        `update lgpd_requests set request_payload = request_payload || $2::jsonb where id = $1`,
        [id, JSON.stringify({ art12: { kind: "refusal", avisados: ["refusal"], reason: "Motivo do aviso anterior." } })],
      );
    };

    const res = await chamar(id);

    expect(h.antesDeGravarARecusa, "o gancho rodou").toBeNull();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: Record<string, unknown> } };
    expect(corpo.data.aviso).toMatchObject({ enviado: false, causa: "ja_avisado" });
    expect(h.enviados, "segundo e-mail de recusa ao titular").toHaveLength(0);
  });

  it("gravar aviso_recusa não apaga o marcador art12 gravado depois da leitura", async () => {
    h.orgAtual = FORA;
    const contato = randomUUID();
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number, email)
       values ($1, $2, 'Titular', 'Titular', '+5511999990009', 'titular.marcador@exemplo.test')`,
      [contato, FORA],
    );
    const id = await pedido({ org: FORA, contato });
    const marcaArt12 = { kind: "extension", avisados: [], reason: "Prorrogado: volume de pedidos." };
    h.antesDeGravarARecusa = async () => {
      await pool.query(
        `update lgpd_requests set request_payload = request_payload || $2::jsonb where id = $1`,
        [id, JSON.stringify({ art12: marcaArt12 })],
      );
    };

    const res = await chamar(id);

    expect(h.antesDeGravarARecusa, "o gancho rodou").toBeNull();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: Record<string, unknown> } };
    expect(corpo.data.aviso).toMatchObject({ enviado: true, marcador_gravado: true });
    expect(h.enviados).toHaveLength(1);
    const { rows } = await pool.query("select request_payload from lgpd_requests where id = $1", [id]);
    expect(rows[0].request_payload.art12, "o marcador da /art12 sobrevive").toEqual(marcaArt12);
    expect(rows[0].request_payload.aviso_recusa).toMatchObject({ desfecho: "recusa" });
  });

  it("organização no Brasil: recusa avisa o titular pela LGPD (art. 18, § 4º), sem prazo de um mês", async () => {
    h.orgAtual = ORG;
    const contato = randomUUID();
    const email = "titular.br@exemplo.test";
    await pool.query(
      `insert into contacts(id, organization_id, name, display_name, phone_number, email)
       values ($1, $2, 'Titular', 'Titular', '+5511999990004', $3)`,
      [contato, ORG, email],
    );
    const id = await pedido({ org: ORG, contato });

    const res = await chamar(id);

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aviso?: Record<string, unknown> } };
    expect(corpo.data.aviso).toMatchObject({ enviado: true, marcador_gravado: true });
    expect((await lerPedido(id)).status).toBe("refused");

    expect(h.enviados, "o titular brasileiro recebe o aviso da recusa").toHaveLength(1);
    const enviado = h.enviados[0]!;
    expect(enviado.to).toBe(email);
    expect(enviado.subject).toContain("não foi atendida");
    expect(enviado.text).toContain(MOTIVO);
    expect(enviado.text).toContain("LGPD, art. 18, § 4º");
    expect(`${enviado.html}${enviado.text}`, "o texto do RGPD não vai ao Brasil").not.toMatch(/RGPD|um mês|prorrog/);

    const hash = createHash("sha256").update(MOTIVO).digest("hex").slice(0, 12);
    const avisos = h.audit.filter((a) => a.action === "lgpd.refusal_notice_sent");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.metadata).toMatchObject({ motivo_hash: hash, lei: "lgpd", marcador_gravado: true });
    expect(avisos[0]!.metadata?.dentro_do_prazo, "o prazo de um mês é do art. 12.º").toBeUndefined();
    expect(JSON.stringify(avisos[0]!.metadata)).not.toContain(MOTIVO);

    const { rows } = await pool.query("select request_payload from lgpd_requests where id = $1", [id]);
    expect(rows[0].request_payload.aviso_recusa).toMatchObject({ desfecho: "recusa", lei: "lgpd", motivo_hash: hash });
    expect(rows[0].request_payload.aviso_recusa).not.toHaveProperty("dentro_do_prazo");
  });
});
