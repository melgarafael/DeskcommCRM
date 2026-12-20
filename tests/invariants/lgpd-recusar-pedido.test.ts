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
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

const RANK = { viewer: 1, agent: 2, manager: 3, admin: 4 } as const;
type Papel = keyof typeof RANK;

const h = vi.hoisted(() => ({
  audit: [] as Array<{ action: string; organizationId?: string; metadata?: Record<string, unknown> }>,
  orgAtual: "",
  papel: "admin" as "viewer" | "agent" | "manager" | "admin",
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (a: { action: string; metadata?: Record<string, unknown> }) => {
    h.audit.push(a);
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
const database = pgComoSupabase(pool);

import type { EventRow } from "@/lib/event-log/dispatcher";
import { POST as recusar } from "@/app/api/v1/lgpd/requests/[id]/refuse/route";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";

const ORG = "97810000-0000-4000-8000-000000000001";
const VIZINHA = "97810000-0000-4000-8000-000000000002";
const ORGS = [ORG, VIZINHA];
const MOTIVO = "Não é cliente desta empresa: a loja foi reinstalada em outra conta.";

async function pedido(campos: {
  org?: string;
  tipo?: "data_request" | "redact" | "store_redact";
  status?: string;
  attempts?: number;
  errorMessage?: string | null;
  contato?: string | null;
  payload?: Record<string, unknown>;
}): Promise<string> {
  const id = randomUUID();
  const tipo = campos.tipo ?? "redact";
  await pool.query(
    `insert into lgpd_requests
       (id, organization_id, request_type, source, contact_id, status, attempts, error_message,
        received_at, due_at, request_payload, scope)
     values ($1, $2, $3, 'nuvemshop', $4, $5, $6, $7, now(), now() + interval '15 days', $9::jsonb, $8)`,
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
    ],
  );
  return id;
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
});

afterEach(() => {
  h.audit.length = 0;
  h.orgAtual = ORG;
  h.papel = "admin";
});

afterAll(async () => {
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
    expect(h.audit).toEqual([
      expect.objectContaining({
        action: "lgpd.request_refused",
        organizationId: ORG,
        metadata: expect.objectContaining({ refused_reason: MOTIVO, status_anterior: "received" }),
      }),
    ]);
  });

  it("o store/redact retido pela trava da reinstalação recente pode ser recusado", async () => {
    h.orgAtual = ORG;
    const id = await pedido({
      tipo: "store_redact",
      status: "pending_review",
      attempts: 1,
      errorMessage: "store_redact_reinstalacao_recente",
    });
    expect((await chamar(id)).status).toBe(200);
    expect((await lerPedido(id)).status).toBe("refused");
  });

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
});
