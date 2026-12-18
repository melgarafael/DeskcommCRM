import { criarOrigemDeFollowup } from "./followup-service-origin";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { isolarFixtureDeFollowup } from "./followup-isolamento";
import { relogioAncoradoNoBanco } from "./followup-relogio";
import { avancarEnrollmentAtivo, type FollowupJobRequest, type TickDeps } from "@/lib/followup/engine";
import { createPgAdminClient } from "@/lib/followup/turn-bridge";
import {
  applyReactivityEvent,
  LIVE_STATUSES,
  type LiveEnrollmentRef,
  type ReactivityAdminClient,
} from "@/lib/followup/reactivity";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { flowGraphSchema, type FlowGraph } from "@/lib/followup/graph-schema";

/**
 * #6507 — `fn_followup_patch` descartava `updated_at`.
 *
 * O motor envia `updated_at` em TODO patch de inscrição (`applyResult` em
 * lib/followup/engine.ts), mas o UPDATE da função SQL não listava a coluna: o
 * valor era jogado fora sem erro e `updated_at` ficava parado no instante da
 * criação. `acordarPorInbound` (lib/followup/reactivity.ts) usa `e.updated_at`
 * como piso para que uma mensagem ANTERIOR à espera não a acorde
 * (`enviadaEm >= updated_at`), então com a coluna velha a guarda deixava passar
 * e uma mensagem antiga gravava `inbound_woke`.
 *
 * Este arquivo roda contra Postgres real, com o adapter pg puro de produção
 * (`createPgAdminClient`, que chama `fn_followup_patch` de verdade) para
 * estacionar a espera. A escrita que estaciona é a que precisa gravar
 * `updated_at`: voltar o UPDATE sem a coluna faz o primeiro caso REPROVAR.
 *
 * A espera é estacionada por `avancarEnrollmentAtivo` (o caminho SEM claim do
 * motor, o mesmo que o relógio inline usa em lib/relogio/executar.ts) e não por
 * `runFollowupTick`: o claim (`fn_claim_due_followup_enrollments`) já escreve
 * `updated_at = now()`, o que mascararia a coluna faltando no UPDATE e deixaria
 * o teste verde mesmo com o defeito de volta.
 *
 * Congela: (1) espera estacionada pelo motor grava `updated_at` do patch, e
 * reprocessar um `message.received` anterior a ela NÃO cria `inbound_woke`;
 * (2) controle positivo — uma mensagem POSTERIOR à espera acorda normalmente
 * (a guarda não está recusando tudo).
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 4,
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await isolarFixtureDeFollowup(pool);
});

// ---- pg-backed ReactivityAdminClient (test-only; prod usa createSupabaseReactivityClient) ----

function reactivityDb(): ReactivityAdminClient {
  return {
    async loadConversationContactId(orgId, conversationId) {
      const { rows } = await pool.query<{ contact_id: string }>(
        `select contact_id from conversations where id = $1 and organization_id = $2`,
        [conversationId, orgId],
      );
      return rows[0]?.contact_id ?? null;
    },
    async loadContactBlocked(orgId, contactId) {
      const { rows } = await pool.query<{ is_blocked: boolean }>(
        `select is_blocked from contacts where id = $1 and organization_id = $2`,
        [contactId, orgId],
      );
      return rows[0]?.is_blocked ?? false;
    },
    async loadLiveEnrollmentsForContact(orgId, contactId, statuses = LIVE_STATUSES): Promise<LiveEnrollmentRef[]> {
      const { rows } = await pool.query<{
        id: string;
        status: LiveEnrollmentRef["status"];
        current_node_id: string;
        steps_taken: number;
        pointer_id: string;
        updated_at: Date | string | null;
        handoff_policy: LiveEnrollmentRef["handoff_policy"];
        trigger_config: unknown;
      }>(
        `select e.id, e.status, e.current_node_id, e.steps_taken, e.pointer_id, e.updated_at,
                p.handoff_policy, p.trigger_config
           from followup_enrollments e
           join followup_flow_pointers p on p.id = e.pointer_id
          where e.organization_id = $1 and e.contact_id = $2 and e.status = any($3)`,
        [orgId, contactId, statuses],
      );
      return rows.map((r) => ({
        id: r.id,
        status: r.status,
        current_node_id: r.current_node_id,
        steps_taken: r.steps_taken,
        pointer_id: r.pointer_id,
        handoff_policy: r.handoff_policy,
        trigger_config: r.trigger_config,
        updated_at:
          r.updated_at === null
            ? undefined
            : r.updated_at instanceof Date
              ? r.updated_at.toISOString()
              : String(r.updated_at),
      }));
    },
    async insertEnrollmentEvent(event) {
      try {
        await pool.query(
          `insert into followup_enrollment_events (organization_id, enrollment_id, node_id, event_type, payload, idempotency_key)
           values ($1, $2, $3, $4, $5, $6)`,
          [event.organization_id, event.enrollment_id, event.node_id, event.event_type, event.payload, event.idempotency_key],
        );
        return { inserted: true };
      } catch (err) {
        if ((err as { code?: string }).code === "23505") return { inserted: false };
        throw err;
      }
    },
    async updateEnrollment(id, orgId, patch) {
      const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
      if (entries.length === 0) return;
      const setSql = entries.map(([k], i) => `${k} = $${i + 3}`).join(", ");
      const values = entries.map(([, v]) => v);
      await pool.query(`update followup_enrollments set ${setSql} where id = $1 and organization_id = $2`, [
        id,
        orgId,
        ...values,
      ]);
    },
    async agoraNoBanco() {
      const { rows } = await pool.query<{ agora: string }>(`select public.fn_agora() as agora`);
      return rows[0]!.agora;
    },
  };
}

// ---- seed helpers (mesmo molde de followup-engine/followup-reactivity) ----

async function seedOrg(org: string): Promise<void> {
  const name = `followup-patch-${org.slice(0, 8)}`;
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, $2, $3, $4) on conflict (id) do nothing`,
    [org, name, name, name],
  );
}

async function seedContact(org: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, display_name) values ($1, 'Patch updated_at Contact') returning id`,
    [org],
  );
  return rows[0]!.id;
}

async function seedFlow(org: string, graph: FlowGraph): Promise<{ pointerId: string; versionId: string }> {
  const { rows: versionRows } = await pool.query<{ id: string }>(
    `insert into followup_flow_versions (organization_id, graph) values ($1, $2) returning id`,
    [org, JSON.stringify(graph)],
  );
  const versionId = versionRows[0]!.id;
  const { rows: pointerRows } = await pool.query<{ id: string }>(
    `insert into followup_flow_pointers (organization_id, name, status, active_version_id, handoff_policy, trigger_config)
     values ($1, $2, 'active', $3, 'pause', $4) returning id`,
    [org, `Patch Flow ${Date.now()}-${Math.random()}`, versionId, JSON.stringify({ kind: "manual" })],
  );
  return { pointerId: pointerRows[0]!.id, versionId };
}

async function seedEnrollment(params: {
  org: string;
  pointerId: string;
  versionId: string;
  contactId: string;
  currentNodeId: string;
  status?: string;
  nextEvalAt?: string;
}): Promise<string> {
  const boundary = await criarOrigemDeFollowup(pool, params.org, params.contactId);
  const { rows } = await pool.query<{ id: string }>(
    `insert into followup_enrollments
       (organization_id, pointer_id, version_id, contact_id, current_node_id, status, next_eval_at, steps_taken, conversation_id, service_boundary)
     values ($1, $2, $3, $4, $5, $6, ${params.nextEvalAt ?? "now() - interval '1 second'"}, 0, $7, $8::jsonb)
     returning id`,
    [
      params.org,
      params.pointerId,
      params.versionId,
      params.contactId,
      params.currentNodeId,
      params.status ?? "active",
      boundary.conversation_id,
      JSON.stringify(boundary),
    ],
  );
  return rows[0]!.id;
}

async function getEnrollment(id: string): Promise<Record<string, unknown>> {
  const { rows } = await pool.query(`select * from followup_enrollments where id = $1`, [id]);
  return rows[0]!;
}

async function getEvents(enrollmentId: string): Promise<{ event_type: string; idempotency_key: string | null }[]> {
  const { rows } = await pool.query(
    `select event_type, idempotency_key from followup_enrollment_events where enrollment_id = $1 order by created_at`,
    [enrollmentId],
  );
  return rows;
}

function eventRow(overrides: Partial<EventRow> & Pick<EventRow, "event_type" | "organization_id" | "payload">): EventRow {
  return {
    id: overrides.id ?? `${Date.now()}-${Math.random()}`,
    entity_kind: "message",
    entity_id: null,
    metadata: {},
    consumed_by: [],
    attempts: 0,
    ...overrides,
  };
}

function makeDeps(jobs: FollowupJobRequest[], db: TickDeps["db"]): TickDeps {
  return {
    db,
    clock: relogioAncoradoNoBanco(),
    enqueueJob: async (job) => {
      jobs.push(job);
    },
  };
}

// ---- graphs ----

const WAIT_GRAPH: FlowGraph = {
  nodes: [
    { id: "t1", type: "trigger", label: "Start", position: { x: 0, y: 0 }, config: {} },
    {
      id: "w1",
      type: "wait",
      label: "Wait",
      position: { x: 0, y: 0 },
      config: { mode: "fixed", duration_ms: 3 * 60 * 60 * 1000 },
    },
    { id: "e1", type: "end", label: "Done", position: { x: 0, y: 0 }, config: { outcome: "converted" } },
  ],
  edges: [
    { id: "t1-w1", source: "t1", target: "w1", priority: 0, condition: { type: "always" } },
    { id: "w1-e1", source: "w1", target: "e1", priority: 0, condition: { type: "always" } },
  ],
};

beforeAll(() => {
  flowGraphSchema.parse(WAIT_GRAPH);
});

/**
 * Estaciona uma espera de 3h pelo motor (via `fn_followup_patch` de verdade) e
 * devolve os instantes usados: `antigo` (updated_at/started_at antes do tick) e
 * `inboundAntigo` (mensagem entre a criação e o estacionamento, como no caso
 * real: criado 13:48:23, mensagem 13:48:37, wait_started 13:48:39).
 */
async function estacionarEspera(org: string): Promise<{
  contactId: string;
  enrollmentId: string;
  antigo: Date;
  inboundAntigo: Date;
}> {
  await seedOrg(org);
  const contactId = await seedContact(org);
  const { pointerId, versionId } = await seedFlow(org, WAIT_GRAPH);
  const enrollmentId = await seedEnrollment({ org, pointerId, versionId, contactId, currentNodeId: "w1" });

  const { rows } = await pool.query<{ antigo: Date; inbound_antigo: Date }>(
    `select now() - interval '60 seconds' as antigo, now() - interval '30 seconds' as inbound_antigo`,
  );
  const antigo = rows[0]!.antigo;
  const inboundAntigo = rows[0]!.inbound_antigo;

  // Envelhece a inscrição: created_at 60s atrás, mensagem 30s atrás, espera 39s.
  await pool.query(
    `update followup_enrollments
        set started_at = $2, updated_at = $2
      where id = $1`,
    [enrollmentId, antigo.toISOString()],
  );

  const db = createPgAdminClient(pool);
  const enrollment = await db.loadEnrollmentById(org, enrollmentId);
  expect(enrollment).not.toBeNull();
  expect(enrollment!.current_node_id).toBe("w1");

  const jobs: FollowupJobRequest[] = [];
  await avancarEnrollmentAtivo(makeDeps(jobs, db), enrollment!);

  return { contactId, enrollmentId, antigo, inboundAntigo };
}

// ---- 1. mensagem anterior à espera não acorda a espera ----------------------

describe("fn_followup_patch grava updated_at — piso do inbound da espera", () => {
  it("mensagem ANTERIOR à espera estacionada não grava inbound_woke", async () => {
    const org = "bbbbbb01-0000-4000-8000-000000000001";
    const { contactId, enrollmentId, inboundAntigo } = await estacionarEspera(org);

    const afterTick = await getEnrollment(enrollmentId);
    expect(afterTick.status).toBe("active");
    expect(afterTick.current_node_id).toBe("w1");
    expect(afterTick.steps_taken).toBe(1);

    const eventsAfterTick = await getEvents(enrollmentId);
    expect(eventsAfterTick.map((e) => e.event_type)).toContain("wait_started");

    const nextEvalDaEspera = new Date(afterTick.next_eval_at as string).getTime();
    expect(nextEvalDaEspera).toBeGreaterThan(Date.now() + 60_000); // parqueada, não "agora"

    // Retry do `message.received` da mensagem que chegou ANTES do estacionamento.
    // Com a coluna velha (o defeito), a guarda `sent_at >= updated_at` deixa
    // passar e a espera de 3h é cortada.
    const antigo = eventRow({
      organization_id: org,
      event_type: "message.received",
      payload: { contact_id: contactId, sent_at: inboundAntigo.toISOString() },
      created_at: inboundAntigo.toISOString(),
    });
    const summary = await applyReactivityEvent(reactivityDb(), () => new Date(), antigo);
    expect(summary).toEqual({ matched: true, reacted: 0 });

    const eventos = await getEvents(enrollmentId);
    expect(eventos.map((e) => e.event_type)).not.toContain("inbound_woke");

    const afterInbound = await getEnrollment(enrollmentId);
    expect(new Date(afterInbound.next_eval_at as string).getTime()).toBe(nextEvalDaEspera);

    // Causa-raiz: o motor enviou `updated_at` no patch; a função SQL tem de ter
    // gravado — senão `updated_at` fica em `antigo` (60 s atrás) e o piso do
    // wake aceita a mensagem de 30 s atrás.
    expect(new Date(afterTick.updated_at as string).getTime()).toBeGreaterThan(inboundAntigo.getTime());
  });

  it("controle positivo: mensagem POSTERIOR à espera acorda (grava inbound_woke)", async () => {
    const org = "bbbbbb02-0000-4000-8000-000000000001";
    const { contactId, enrollmentId } = await estacionarEspera(org);

    const depois = new Date(Date.now() + 1_000).toISOString();
    const nova = eventRow({
      organization_id: org,
      event_type: "message.received",
      payload: { contact_id: contactId, sent_at: depois },
      created_at: depois,
    });
    const summary = await applyReactivityEvent(reactivityDb(), () => new Date(), nova);
    expect(summary).toEqual({ matched: true, reacted: 1 });

    const eventos = await getEvents(enrollmentId);
    expect(eventos.map((e) => e.event_type)).toContain("inbound_woke");

    const afterWake = await getEnrollment(enrollmentId);
    expect(new Date(afterWake.next_eval_at as string).getTime()).toBeLessThanOrEqual(Date.now() + 2_000);
  });
});
