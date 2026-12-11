import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as Queue from "@/lib/agent-engine/queue/queue";

/**
 * #5926(b) — turno acima de 600 s: respostas de DUAS execuções.
 *
 * O lease do `inbound_turn` é `QUEUE_VISIBILITY_TIMEOUT_MS` (600 s por default,
 * `env.ts:88`) e nada o renova durante o turno. Passado o lease, o reaper devolve
 * o job (`queue.ts` `reapExpiredJobs`) e outro worker o pega de novo com o
 * primeiro ainda rodando.
 *
 * A bolha `(job_id, seq)` não se repete — o `unique (job_id, seq)` do
 * `send_ledger` transforma a repetição em `already_sent` —, mas a segunda
 * execução começa o `seq` do ZERO: a bolha 1 dela é descartada calada e a bolha 2
 * sai. O cliente recebe a bolha 1 da primeira execução e a bolha 2 da segunda.
 *
 * A régua de "já respondido" não cobre isto DE PROPÓSITO (ignora as linhas do
 * próprio job, `turno-ja-respondido.ts:145`). O que falta é o reaper saber que o
 * turno que ele está devolvendo já falou — e o lease ser renovado enquanto o
 * worker está vivo.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG = "eee30000-0000-4000-8000-000000000001";
const CONTACT = "eee30000-0000-4000-8000-000000000002";
const SESSION = "eee30000-0000-4000-8000-000000000003";
const CONV = "eee30000-0000-4000-8000-000000000004";

const LEASE = 600_000;
/** O turno medido na issue: passou do lease e ainda está rodando. */
const ALEM_DO_LEASE = `now() - interval '601 seconds'`;

let fila: typeof Queue;

/** O job de um turno, com a mensagem que o disparou. */
async function enfileiraTurno(): Promise<string> {
  const msgId = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered','oi','external_device',now(),now())`,
    [msgId, ORG, CONV, SESSION, CONTACT],
  );
  const { job } = await fila.enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTACT,
    payload: {
      conversation_id: CONV,
      contact_id: CONTACT,
      channel_session_id: SESSION,
      inbound_message_id: msgId,
      crm_event_id: crypto.randomUUID(),
    },
    maxAttempts: 3,
  });
  return job.id;
}

/** A bolha que uma execução já entregou ao cliente, com a linha do ledger. */
async function bolhaEnviada(jobId: string, seq = 1): Promise<void> {
  const msgId = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at)
     values ($1,$2,$3,$4,$5,'text','outbound','sent','resposta','ai',now(),now())`,
    [msgId, ORG, CONV, SESSION, CONTACT],
  );
  await pool.query(
    `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id)
     values ($1,$2,$3,$4,'h','accepted',$5)`,
    [ORG, CONTACT, jobId, seq, msgId],
  );
}

async function estadoDoJob(jobId: string) {
  const { rows } = await pool.query<{
    status: string;
    attempts: number;
    locked_by: string | null;
    lease: string | null;
  }>(
    `select status, attempts, locked_by, payload->>'lease_renovado_em' as lease
       from job_queue where id = $1`,
    [jobId],
  );
  return rows[0]!;
}

/** Faz o relógio do lease passar sem mexer em mais nada — o turno ainda roda. */
async function passaDoLease(jobId: string): Promise<void> {
  await pool.query(`update job_queue set locked_at = ${ALEM_DO_LEASE} where id = $1`, [jobId]);
}

beforeAll(async () => {
  fila = await import("@/lib/agent-engine/queue/queue");
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'turno-longo','Turno Longo','Turno Longo') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'turno-longo','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
});

beforeEach(async () => {
  await pool.query("delete from send_ledger where organization_id = $1", [ORG]);
  await pool.query("delete from messages where organization_id = $1", [ORG]);
  await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  await pool.query("delete from conversations where organization_id = $1", [ORG]);
  await pool.query("delete from contacts where organization_id = $1", [ORG]);
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1,$2,'Contato do turno longo','+5511999880777')`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [CONV, ORG, CONTACT, SESSION],
  );
});

describe("§1 o reaper e a execução que já falou", () => {
  it("devolver o lease de um turno que JÁ entregou bolha não dá o job a uma segunda execução", async () => {
    const jobId = await enfileiraTurno();
    const [a] = await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    expect(a?.id).toBe(jobId);
    // A execução A respondeu a primeira bolha e continuou trabalhando…
    await bolhaEnviada(jobId, 1);
    const respostas = ["A:bolha-1"];
    // …e passou do lease.
    await passaDoLease(jobId);

    const reaped = await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE });

    // ANTES do conserto: `revived: 1` e o status volta a `pending`.
    expect(reaped).toMatchObject({ revived: 0, concluidos: 1 });
    expect((await estadoDoJob(jobId)).status).toBe("done");

    // Nenhuma segunda execução é claimada: o cliente não recebe a bolha 2 de outra.
    const [b] = await fila.claimJobs(pool, { workerId: "worker-B", maxConcurrency: 1 });
    if (b) respostas.push("B:bolha-1");
    expect(b).toBeUndefined();
    expect(respostas).toEqual(["A:bolha-1"]);
  });

  it("controle: o turno que NÃO falou volta para a fila — silêncio é pior que repetir", async () => {
    const jobId = await enfileiraTurno();
    const [a] = await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    expect(a?.id).toBe(jobId);
    await passaDoLease(jobId);

    const reaped = await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE });
    expect(reaped.revived).toBe(1);

    const redisparados = await fila.claimJobs(pool, { workerId: "worker-B", maxConcurrency: 1 });
    expect(redisparados.map((j) => j.id)).toEqual([jobId]);
    expect(await estadoDoJob(jobId)).toMatchObject({ attempts: 2, locked_by: "worker-B" });
  });

  it("controle: bolha só RETIDA (queued) não é resposta — o turno que caiu volta para a fila", async () => {
    // `queued` = aceito e retido com a sessão fora de WORKING: nada chegou ao
    // cliente. Medição do @angelusbr no #5973: fechar como `done` aqui deixava o
    // contato sem resposta (0 bolhas entregues). Igual à main: volta a `pending`.
    const jobId = await enfileiraTurno();
    await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    await bolhaEnviada(jobId, 1);
    await pool.query(`update send_ledger set status = 'queued' where job_id = $1`, [jobId]);
    await passaDoLease(jobId);

    expect(await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE })).toMatchObject({
      revived: 1,
      concluidos: 0,
    });
    expect((await estadoDoJob(jobId)).status).toBe("pending");
  });

  it("controle: bolha VETADA não é resposta — o job volta e o turno roda", async () => {
    const jobId = await enfileiraTurno();
    await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    await bolhaEnviada(jobId, 1);
    await pool.query(`update send_ledger set status = 'vetoed' where job_id = $1`, [jobId]);
    await passaDoLease(jobId);

    expect((await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE })).revived).toBe(1);
  });

  it("follow-up não é resposta do turno: o lease dele volta para a fila mesmo com envio", async () => {
    const jobId = await enfileiraTurno();
    await pool.query(`update job_queue set kind = 'followup_turn' where id = $1`, [jobId]);
    await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    await bolhaEnviada(jobId, 1);
    await passaDoLease(jobId);

    expect((await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE })).revived).toBe(1);
  });
});

describe("§2 o lease é renovado durante o turno", () => {
  it("turno que passou de 600 s continua sendo do worker que o claimou", async () => {
    const filaComLease = fila as typeof Queue & {
      renovarLease?: (db: pg.Pool, job: { jobId: string; workerId: string }) => Promise<boolean>;
    };
    expect(
      typeof filaComLease.renovarLease,
      "renovarLease não existe: o turno longo perde o lease e é reexecutado",
    ).toBe("function");
    if (!filaComLease.renovarLease) return;

    const jobId = await enfileiraTurno();
    const [a] = await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    expect(a?.id).toBe(jobId);
    await passaDoLease(jobId);

    // O que o worker faz a cada fração do lease enquanto o handler roda.
    expect(
      await filaComLease.renovarLease(pool, { jobId, workerId: "worker-A" }),
    ).toBe(true);

    // O reaper não vê mais o job como órfão…
    expect((await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE })).revived).toBe(0);
    expect(await estadoDoJob(jobId)).toMatchObject({ status: "running", attempts: 1, locked_by: "worker-A" });

    // A batida NÃO mexe na marca da aquisição: `locked_at` é comparado por
    // igualdade no `completeJob` e na cerca do turno (`fronteira-server.ts:103`).
    // (Aqui o relógio do lease foi simulado recuando `locked_at`; em produção a
    // coluna fica parada e quem anda é o tempo, então a CAS continua casando.)
    const marca = async () =>
      (await pool.query<{ locked_at: string }>(
        `select locked_at::text as locked_at from job_queue where id = $1`,
        [jobId],
      )).rows[0]!.locked_at;
    const antesDaBatida = await marca();
    await filaComLease.renovarLease(pool, { jobId, workerId: "worker-A" });
    expect(await marca()).toBe(antesDaBatida);

    // E a conclusão de A continua valendo (a CAS usa a marca que está no banco).
    await fila.completeJob(pool, jobId, "worker-A", undefined, antesDaBatida);
    expect(await estadoDoJob(jobId)).toMatchObject({ status: "done" });
  });

  it("batida parada no teto: o lease vence e o reaper devolve o job", async () => {
    // O worker para de renovar no teto (`comLeaseVivo`, 3 × o lease). No padrão,
    // a última batida é aos 1600 s do turno; o reaper conta a idade a partir dela.
    const jobId = await enfileiraTurno();
    await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    await pool.query(
      `update job_queue
          set locked_at = now() - interval '2201 seconds',
              payload = payload || jsonb_build_object('lease_renovado_em', now() - interval '601 seconds')
        where id = $1`,
      [jobId],
    );

    expect((await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE })).revived).toBe(1);
    expect(await estadoDoJob(jobId)).toMatchObject({ status: "pending", locked_by: null });

    // O claim seguinte apaga a batida herdada do lease que morreu.
    await fila.claimJobs(pool, { workerId: "worker-B", maxConcurrency: 1 });
    expect(await estadoDoJob(jobId)).toMatchObject({ locked_by: "worker-B", lease: null });
  });

  it("controle: batida recente segura o lease mesmo com locked_at antigo", async () => {
    const jobId = await enfileiraTurno();
    await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    await pool.query(
      `update job_queue
          set locked_at = now() - interval '2201 seconds',
              payload = payload || jsonb_build_object('lease_renovado_em', now() - interval '599 seconds')
        where id = $1`,
      [jobId],
    );

    expect((await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE })).revived).toBe(0);
    expect(await estadoDoJob(jobId)).toMatchObject({ status: "running", locked_by: "worker-A" });
  });

  it("quem perdeu o lease não renova nada (o UPDATE não acha a linha)", async () => {
    const filaComLease = fila as typeof Queue & {
      renovarLease?: (db: pg.Pool, job: { jobId: string; workerId: string }) => Promise<boolean>;
    };
    if (!filaComLease.renovarLease) return;

    const jobId = await enfileiraTurno();
    await fila.claimJobs(pool, { workerId: "worker-A", maxConcurrency: 1 });
    await passaDoLease(jobId);
    await fila.reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE });
    await fila.claimJobs(pool, { workerId: "worker-B", maxConcurrency: 1 });

    expect(
      await filaComLease.renovarLease(pool, { jobId, workerId: "worker-A" }),
    ).toBe(false);
    expect(await estadoDoJob(jobId)).toMatchObject({ locked_by: "worker-B" });
  });
});