import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { carimboExigido, claimOfJob } from "@/lib/agent-engine/queue/claim";
import { claimJobs, completeJob, enqueueJob, reapExpiredJobs, rescheduleJob, type JobRow } from "@/lib/agent-engine/queue/queue";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import { requireCurrentAutonomousTurn } from "@/lib/atendimento/fronteira-server";
import { disporJobAposFalha } from "@/workers/agent-worker/dispor-job-apos-falha";

/**
 * O CARIMBO DO CLAIM É O QUE SEPARA DUAS EXECUÇÕES DO MESMO WORKER.
 *
 * `locked_by` é um por processo (`agent-engine-<host>-<pid>`), e um processo roda
 * vários jobs ao mesmo tempo. Quando o job sai das mãos de uma execução (aqui, o
 * reaper) e volta ao MESMO worker, só o `locked_at` distingue a execução velha da
 * nova. Sem ele, a escrita final da velha casa com o claim novo. A cerca do envio
 * já recusava; a escrita final passa a exigir o carimbo na produção
 * (`carimboExigido`, cerca em `tests/unit/escrita-final-exige-carimbo.test.ts`).
 */
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 3,
});
const ORG = randomUUID();
const CONTATO = randomUUID();
const log = { warn: () => {} };

beforeAll(async () => {
  await pool.query(`insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Carimbo','Carimbo')`, [ORG]);
  await pool.query(`insert into contacts(id,organization_id,name,phone_number) values($1,$2,'Cliente','+5511900000091')`, [CONTATO, ORG]);
});
afterAll(() => pool.end());

/** A execução A pega o job, o reaper o devolve, e a execução B do MESMO worker o pega de novo. */
async function doisClaimsDoMesmoWorker(): Promise<{ a: JobRow; b: JobRow }> {
  await pool.query(`delete from job_queue where organization_id = $1`, [ORG]);
  const { job } = await enqueueJob(pool, ORG, { kind: "inbound_turn", leadId: CONTATO });
  const [a] = await claimJobs(pool, { workerId: "w1", maxConcurrency: 8 });
  expect(a?.id).toBe(job.id);
  await pool.query(`update job_queue set locked_at = locked_at - interval '1 hour' where id = $1`, [job.id]);
  await reapExpiredJobs(pool, { visibilityTimeoutMs: 600_000 });
  const [b] = await claimJobs(pool, { workerId: "w1", maxConcurrency: 8 });
  expect(b?.id).toBe(job.id);
  expect(b!.claim_acquired_at).not.toBe(a!.claim_acquired_at);
  return { a: a!, b: b! };
}

const estado = async (id: string) =>
  (await pool.query<{ status: string; locked_at: string | null }>(`select status, locked_at::text from job_queue where id = $1`, [id])).rows[0]!;

describe("escrita final do job: o carimbo do claim", () => {
  it("POR QUE: sem carimbo, a escrita da execução velha casa com o claim novo do mesmo worker", async () => {
    const { a, b } = await doisClaimsDoMesmoWorker();
    expect(await rescheduleJob(pool, a.id, "w1", { delayMs: 0, reason: "execução velha" })).not.toBeNull();
    expect(await estado(a.id)).toEqual({ status: "pending", locked_at: null });
    // e o completeJob conclui o job de B
    const outro = await doisClaimsDoMesmoWorker();
    await completeJob(pool, outro.a.id, "w1");
    expect((await estado(outro.a.id)).status).toBe("done");
    void b;
  });

  it("com o carimbo da execução velha, a escrita é recusada e o claim novo segue", async () => {
    const { a, b } = await doisClaimsDoMesmoWorker();
    expect(await rescheduleJob(pool, a.id, "w1", { delayMs: 0, reason: "velha", acquiredAt: carimboExigido(claimOfJob(a)) })).toBeNull();
    await expect(completeJob(pool, a.id, "w1", undefined, carimboExigido(claimOfJob(a)))).rejects.toThrow(/lease/);
    expect(await estado(a.id)).toEqual({ status: "running", locked_at: b.claim_acquired_at });
  });

  it("a cerca do envio já tratava assim: a nova passa, a velha e a sem carimbo são recusadas", async () => {
    const { a, b } = await doisClaimsDoMesmoWorker();
    await expect(requireCurrentAutonomousTurn(pool, b)).resolves.toBeUndefined();
    await expect(requireCurrentAutonomousTurn(pool, a)).rejects.toBeInstanceOf(StaleServiceBoundaryError);
    await expect(requireCurrentAutonomousTurn(pool, { ...a, claim_acquired_at: undefined })).rejects.toBeInstanceOf(StaleServiceBoundaryError);
  });

  it("carimboExigido lança sem carimbo, como a cerca do envio", () => {
    expect(() => carimboExigido(undefined)).toThrow(StaleServiceBoundaryError);
    expect(() => carimboExigido(claimOfJob({ locked_by: "w1", claim_acquired_at: undefined }))).toThrow(StaleServiceBoundaryError);
  });

  it("disporJobAposFalha: job sem carimbo não grava nada, fica para o reaper, e o aviso aparece", async () => {
    const { b } = await doisClaimsDoMesmoWorker();
    const avisos: Array<[string, unknown]> = [];
    const logQueVe = { warn: (msg: string, ctx?: unknown) => void avisos.push([msg, ctx]) };
    await disporJobAposFalha(pool, { ...b, claim_acquired_at: undefined }, "w1", new Error("falhou"), true, logQueVe);
    expect(await estado(b.id)).toEqual({ status: "running", locked_at: b.claim_acquired_at });
    expect(avisos).toEqual([[expect.stringContaining("reaper"), { job_id: b.id, kind: "inbound_turn" }]]);
  });

  it("disporJobAposFalha terminal com carimbo: cancela gravando só a 1ª linha do motivo, até 300 caracteres", async () => {
    const { b } = await doisClaimsDoMesmoWorker();
    const linha = "x".repeat(400);
    await disporJobAposFalha(pool, b, "w1", new Error(`${linha}\nsegunda linha`), true, log);
    const { rows } = await pool.query<{ status: string; last_error: string }>(`select status, last_error from job_queue where id = $1`, [b.id]);
    expect(rows[0]).toEqual({ status: "failed", last_error: "x".repeat(300) });
  });

  it("CONTROLE: com o carimbo, disporJobAposFalha grava a falha", async () => {
    const { b } = await doisClaimsDoMesmoWorker();
    await disporJobAposFalha(pool, b, "w1", new Error("falhou"), false, log);
    expect((await estado(b.id)).status).toBe("pending");
  });
});
