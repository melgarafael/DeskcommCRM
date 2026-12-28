import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { enforceHolds } from "@/lib/agent-engine/edge/crm/session-watchdog";
import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { claimJobs, completeJob, type JobRow } from "@/lib/agent-engine/queue/queue";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import { withServiceJob } from "@/lib/atendimento/fronteira-server";
import { runFollowupTick, type TickDeps, type TickSummary } from "@/lib/followup/engine";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { MAX_ACTION_RECHECKS } from "@/lib/followup/node-handlers";
import { completeTurnForEnrollment, createPgAdminClient } from "@/lib/followup/turn-bridge";

import { isolarFixtureDeFollowup } from "./followup-isolamento";
import { relogioAncoradoNoBanco } from "./followup-relogio";
import { criarOrigemDeFollowup } from "./followup-service-origin";

/**
 * #7201 — o follow-up com o envio RETIDO, contra o Postgres: a retenção, a
 * liberação, o claim e a cerca do turno são os de produção. O tempo é encurtado
 * vencendo `next_eval_at`; a passagem das horas está em
 * `tests/unit/envio-retido-nao-mata-a-inscricao-7201.test.ts`.
 */
if (!process.env.TEST_DB_CONTAINER) throw new Error("Rode por pnpm test:db");
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});

const ORG = "72010000-0000-4000-8000-000000000001";
const CANAL = "72010000-0000-4000-8000-000000000002";
const MANAGER = "72010000-0000-4000-8000-000000000003";
const WORKER = "worker-7201";
const MAIS_QUE_O_ORCAMENTO = MAX_ACTION_RECHECKS + 4;

const GRAFO = flowGraphSchema.parse({
  nodes: [
    { id: "a1", type: "action", label: "Msg", position: { x: 0, y: 0 }, config: { mode: "ai_message", prompt_hint: "retome" } },
    { id: "e1", type: "end", label: "Fim", position: { x: 0, y: 0 }, config: { outcome: "converted" } },
  ],
  edges: [{ id: "a1-e1", source: "a1", target: "e1", priority: 0, condition: { type: "always" } }],
});

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, 'retido-7201', 'Retido', 'Retido')`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status)
     values ($1, $2, 'retido-7201', '\\x00'::bytea, 'WORKING')`,
    [CANAL, ORG],
  );
  // Janela de 24 h: a volta é medida pela fila, sem cruzar a noite.
  await pool.query(
    `insert into channel_knobs (organization_id, channel_session_id, window_start_hour, window_end_hour, timezone, allow_sunday)
     values ($1, $2, 0, 24, 'UTC', true)`,
    [ORG, CANAL],
  );
  await pool.query(`insert into auth.users (id, email) values ($1, 'manager-7201@invariant.test')`, [MANAGER]);
  await pool.query(
    `insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, 'manager', now())`,
    [MANAGER, ORG],
  );
});

beforeEach(async () => {
  await isolarFixtureDeFollowup(pool);
  await pool.query(`delete from job_queue where organization_id = $1`, [ORG]);
  await voltar();
});

afterAll(async () => {
  await pool.end();
});

async function inscrever(): Promise<string> {
  const id = async (sql: string, params: unknown[]) => (await pool.query<{ id: string }>(sql, params)).rows[0]!.id;
  const contato = await id(`insert into contacts (organization_id, display_name) values ($1, 'Contato') returning id`, [ORG]);
  const versao = await id(`insert into followup_flow_versions (organization_id, graph) values ($1, $2) returning id`, [
    ORG, JSON.stringify(GRAFO),
  ]);
  const fluxo = await id(
    `insert into followup_flow_pointers (organization_id, name, status, active_version_id)
     values ($1, 'Fluxo ' || gen_random_uuid(), 'active', $2) returning id`,
    [ORG, versao],
  );
  const origem = await criarOrigemDeFollowup(pool, ORG, contato);
  return id(
    `insert into followup_enrollments
       (organization_id, pointer_id, version_id, contact_id, current_node_id, status, next_eval_at, conversation_id, service_boundary)
     values ($1, $2, $3, $4, 'a1', 'active', now() - interval '1 second', $5, $6::jsonb) returning id`,
    [ORG, fluxo, versao, contato, origem.conversation_id, JSON.stringify(origem)],
  );
}

const deps = (): TickDeps => ({
  db: createPgAdminClient(pool),
  clock: relogioAncoradoNoBanco(),
  enqueueJob: async (job) => {
    await pool.query(
      `insert into job_queue (organization_id, contact_id, kind, payload) values ($1, $2, 'followup_turn', $3)`,
      [job.organization_id, job.contact_id, job.payload],
    );
  },
});

async function ticks(quantos: number): Promise<TickSummary[]> {
  const resumos: TickSummary[] = [];
  for (let i = 0; i < quantos; i++) {
    await pool.query(
      `update followup_enrollments set next_eval_at = now() - interval '1 second'
        where organization_id = $1 and status = 'active'`,
      [ORG],
    );
    resumos.push(await runFollowupTick(deps(), { limit: 20 }));
  }
  return resumos;
}

const inscricao = async (id: string) =>
  (await pool.query(`select status, cancel_reason, steps_taken, current_node_id from followup_enrollments where id = $1`, [id]))
    .rows[0] as { status: string; cancel_reason: string | null; steps_taken: number; current_node_id: string };

const turnos = async (id: string) =>
  (
    await pool.query<{ estado: string }>(
      `select status || coalesce('|' || last_error, '') as estado from job_queue
        where payload->>'followup_enrollment_id' = $1 order by created_at, id`,
      [id],
    )
  ).rows.map((r) => r.estado);

async function saude(ativo: boolean, razao: string | null) {
  await pool.query(
    `insert into channel_session_health (organization_id, channel_session_id, status, health_hold_active, health_hold_reason)
     values ($1, $2, 'WORKING', $3, $4)
     on conflict (organization_id, channel_session_id)
     do update set health_hold_active = excluded.health_hold_active, health_hold_reason = excluded.health_hold_reason`,
    [ORG, CANAL, ativo, razao],
  );
}

async function voltar() {
  await pool.query(`update channel_sessions set status = 'WORKING' where id = $1`, [CANAL]);
  await saude(false, null);
}

const CAUSAS: Array<[string, () => Promise<unknown>]> = [
  ["canal fora do ar", () => pool.query(`update channel_sessions set status = 'STOPPED' where id = $1`, [CANAL])],
  ["número novo ainda não liberado (go_live)", () => saude(true, "go_live")],
];

const claim = async () =>
  (await claimJobs(pool, { workerId: WORKER, maxConcurrency: 50 })).filter((j) => j.organization_id === ORG);

/** O turno como o worker o roda: pela cerca real, até fechar a inscrição e o job. */
async function rodar(job: JobRow, envios: string[]) {
  const id = job.payload.followup_enrollment_id as string;
  await withServiceJob(pool, job, async () => {
    envios.push(id);
    await completeTurnForEnrollment(
      createPgAdminClient(pool), ORG, id, "a1", { kind: "sent" }, relogioAncoradoNoBanco(), job.id, claimOfJob(job)!,
    );
  });
  await completeJob(pool, job.id, WORKER);
}

describe.each(CAUSAS)("#7201 — %s", (_nome, derrubar) => {
  it("⭐ passa do orçamento viva e, na volta, cada inscrição envia uma única vez, sem `service_boundary_stale`", async () => {
    const ids = [await inscrever(), await inscrever(), await inscrever()];
    await derrubar();
    await ticks(1);
    expect((await enforceHolds(pool)).held).toBe(3);

    const espera = await ticks(MAIS_QUE_O_ORCAMENTO);
    expect(espera.map((r) => [r.dead, r.failed])).toEqual(espera.map(() => [0, 0]));
    for (const id of ids) {
      expect(await inscricao(id)).toMatchObject({ status: "active", current_node_id: "a1", steps_taken: 1 });
      expect(await turnos(id)).toEqual(["pending"]);
    }

    await voltar();
    expect((await enforceHolds(pool)).released).toBe(3);
    const envios: string[] = [];
    const primeiros = await claim();
    expect(primeiros).toHaveLength(1);
    await rodar(primeiros[0]!, envios);

    // As outras duas têm a vez marcada para daqui a 5 e 10 min: esperar por ela
    // também não gasta o orçamento.
    const fila = await ticks(MAIS_QUE_O_ORCAMENTO);
    expect(fila.every((r) => r.dead === 0)).toBe(true);
    await pool.query(`update job_queue set run_after = now() where organization_id = $1 and status = 'pending'`, [ORG]);
    for (const job of await claim()) await rodar(job, envios);
    await ticks(1);

    expect([...envios].sort()).toEqual([...ids].sort());
    for (const id of ids) {
      expect((await inscricao(id)).status).toBe("completed");
      expect(await turnos(id)).toEqual(["done"]);
    }
    expect(await claim()).toEqual([]);
  });

  it("⭐ quem respondeu ou pediu para parar durante a queda não recebe a retomada", async () => {
    const id = await inscrever();
    await derrubar();
    await ticks(1);
    await enforceHolds(pool);
    // A escrita da reatividade e do opt-out: cancelar a inscrição.
    await pool.query(
      `update followup_enrollments set status = 'cancelled', cancel_reason = 'replied', next_eval_at = null, completed_at = now()
        where id = $1`,
      [id],
    );
    expect(await turnos(id)).toEqual(["failed|inscricao_encerrada"]);

    await voltar();
    expect((await enforceHolds(pool)).released).toBe(0);
    expect(await claim()).toEqual([]);
  });
});

describe("#7201 — worker parado de verdade", () => {
  it("canal no ar e o turno sem dono: termina em `dead` e o turno sai da fila", async () => {
    const id = await inscrever();
    await ticks(MAIS_QUE_O_ORCAMENTO);
    expect(await inscricao(id)).toMatchObject({ status: "dead", cancel_reason: "action_turn_never_completed" });
    expect(await turnos(id)).toEqual(["failed|inscricao_encerrada"]);
  });

  it("canal de volta e ninguém solta o turno: a marca de retenção não segura a inscrição para sempre", async () => {
    const id = await inscrever();
    await CAUSAS[0]![1]();
    await ticks(1);
    await enforceHolds(pool);
    await ticks(3);
    await voltar();
    await ticks(MAIS_QUE_O_ORCAMENTO);
    expect((await inscricao(id)).status).toBe("dead");
  });
});

describe("#7201 — a inscrição que acaba encerra o turno que ficou na fila", () => {
  it("cancelada pela tela, por um gestor logado", async () => {
    const id = await inscrever();
    const vizinha = await inscrever();
    await ticks(1);
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role authenticated");
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: MANAGER, role: "authenticated" }),
      ]);
      const { rowCount } = await c.query(
        `update followup_enrollments set status = 'cancelled', cancel_reason = 'manual', next_eval_at = null, completed_at = now()
          where id = $1`,
        [id],
      );
      expect(rowCount).toBe(1);
      await c.query("commit");
    } catch (err) {
      await c.query("rollback");
      throw err;
    } finally {
      c.release();
    }
    expect(await turnos(id)).toEqual(["failed|inscricao_encerrada"]);
    expect(await turnos(vizinha), "só o turno da inscrição que acabou").toEqual(["pending"]);
  });

  it("pausar não encerra: a retomada ainda precisa do turno", async () => {
    const id = await inscrever();
    await ticks(1);
    await pool.query(`update followup_enrollments set status = 'paused_manual', next_eval_at = null where id = $1`, [id]);
    expect(await turnos(id)).toEqual(["pending"]);
  });

  it("o turno que já roda não é tocado, e a cerca o recusa: é daqui que vinha o `service_boundary_stale`", async () => {
    const id = await inscrever();
    await ticks(1);
    const [job] = await claim();
    await pool.query(
      `update followup_enrollments set status = 'dead', next_eval_at = null, completed_at = now() where id = $1`,
      [id],
    );
    expect(await turnos(id)).toEqual(["running"]);
    const envios: string[] = [];
    await expect(rodar(job!, envios)).rejects.toBeInstanceOf(StaleServiceBoundaryError);
    expect(envios).toEqual([]);
  });
});
