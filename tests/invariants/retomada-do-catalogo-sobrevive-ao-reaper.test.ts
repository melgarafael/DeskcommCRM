/**
 * #5982 — o reaper não pode fechar como `done` um turno com a retomada do
 * catálogo a meio caminho.
 *
 * O ramo `done` do `reapExpiredJobs` (#5973) existe para o turno que JÁ falou
 * não voltar à fila e responder em dobro. Ele lê `send_ledger.status='accepted'`
 * do job — e a retomada da apresentação do catálogo
 * (`lib/catalogo/retomada-de-apresentacao.ts`) envia item por item dentro DESTE
 * mesmo `inbound_turn`. Entre o item 1 (`accepted`) e o item 2 existe uma janela:
 * se a execução cai ali (lease vencido), o reaper via `done` e as bolhas que
 * faltavam do catálogo nunca saem.
 *
 * O progresso da retomada já está gravado — não precisa de campo novo:
 *   - `job_queue.catalog_presentation_snapshot` (coluna interna) guarda o plano
 *     congelado, `sends_already_counted` (o offset de seq do turno) e
 *     `plan.physical_message_count` (quantas bolhas o plano ocupa);
 *   - `send_ledger` guarda, por `(job_id, seq)`, o que já saiu.
 * Logo "a retomada está no meio" = existe seq do plano sem linha no ledger.
 *
 * Cada caso abaixo é um dos lados da régua: a retomada viva volta para a fila e
 * o item restante SAI; o turno que só respondeu continua fechando `done` (a
 * resposta em dobro do #5973 não volta); a retomada completa fecha normalmente.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { claimJobs, reapExpiredJobs, type JobRow } from "@/lib/agent-engine/queue/queue";
import { resolveAndSnapshotCatalogPresentation } from "@/lib/catalogo/snapshot-de-apresentacao";
import { resumePersistedCatalogPresentation } from "@/lib/catalogo/retomada-de-apresentacao";
import { withServiceJob } from "@/lib/atendimento/fronteira-server";
import { criarOrigemDeFollowup } from "./followup-service-origin";

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

const LEASE = 600_000;
/** O turno medido na issue: passou do lease e a execução ainda segurava o job. */
const ALEM_DO_LEASE = `now() - interval '601 seconds'`;
const log = { info() {}, warn() {}, error() {}, debug() {} };

const orgs: string[] = [];
beforeEach(async () => {
  // O harness isola o banco por ARQUIVO; dentro dele, cada caso limpa o seu.
  for (const org of orgs) {
    await pool.query("delete from send_ledger where organization_id = $1", [org]);
    await pool.query("delete from job_queue where organization_id = $1", [org]);
  }
  orgs.length = 0;
});

interface Fixture {
  org: string;
  contact: string;
  conversation: string;
  channel: string;
  job: JobRow;
  operation: { organizationId: string; agentId: string; versionId: string; revision: string };
}

/** Dois produtos com apresentação de TEXTO: o plano tem 2 bolhas físicas. */
async function fixture(): Promise<Fixture> {
  const org = randomUUID();
  const contact = randomUUID();
  const agent = randomUUID();
  const version = randomUUID();
  const user = randomUUID();
  orgs.push(org);
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Catálogo sintético','Catálogo sintético')",
    [org],
  );
  await pool.query("insert into auth.users(id,email) values($1,$2)", [
    user,
    `${user}@invariant.test`,
  ]);
  await pool.query(
    "insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,'manager',now())",
    [org, user],
  );
  await pool.query(
    "insert into contacts(id,organization_id,name,display_name,phone_number,source) values($1,$2,'Titular sintético','Titular sintético','+5511900000001','whatsapp')",
    [contact, org],
  );
  const boundary = await criarOrigemDeFollowup(pool, org, contact);
  const conversation = boundary.conversation_id;
  const channel = (
    await pool.query("select channel_session_id from conversations where id=$1", [conversation])
  ).rows[0]!.channel_session_id as string;
  await pool.query(
    "update channel_sessions set metadata=metadata||'{\"ai_gate\":\"open\"}'::jsonb,status='WORKING' where id=$1",
    [channel],
  );
  await pool.query(
    "insert into channel_knobs(organization_id,channel_session_id,throttle_ms,jitter_max_ms,window_start_hour,window_end_hour,resposta_start_hour,resposta_end_hour,timezone) values($1,$2,0,0,0,24,0,24,'UTC')",
    [org, channel],
  );
  await pool.query(
    "insert into ai_agents(id,organization_id,name,system_prompt,operation_mode) values($1,$2,'Agente sintético','Responda só com fatos confirmados.','automatic')",
    [agent, org],
  );
  await pool.query(
    "insert into ai_agent_versions(id,organization_id,agent_id,version_number,system_prompt,provider,model,channel_session_id,status) values($1,$2,$3,1,'Responda só com fatos confirmados.','anthropic','test-model',$4,'published')",
    [version, org, agent, channel],
  );
  await pool.query("update ai_agents set published_version_id=$1 where id=$2", [version, agent]);
  await pool.query("update conversations set active_ai_agent_id=$1 where id=$2", [
    agent,
    conversation,
  ]);
  const operation = {
    organizationId: org,
    agentId: agent,
    versionId: version,
    revision: String(
      (
        await pool.query("select operation_revision::text revision from ai_agents where id=$1", [
          agent,
        ])
      ).rows[0]!.revision,
    ),
  };
  for (const [i, code] of ["A", "B"].entries()) {
    const product = randomUUID();
    await pool.query(
      "insert into catalog_products(id,organization_id,codigo,nome,preco_cents) values($1,$2,$3,$4,100)",
      [product, org, code, i === 0 ? "Item Azul" : "Produto Verde"],
    );
    await pool.query(
      "insert into catalog_product_presentations(organization_id,catalog_product_id,enabled,kind,text_content,use_catalog_photos,show_price) values($1,$2,true,'text',$3,false,false)",
      [
        org,
        product,
        i === 0 ? "Suporte durante a instalação." : "Mantenha seu estoque organizado.",
      ],
    );
  }
  // O trigger do job deriva a origem desta mensagem persistida — nunca de um
  // UUID inventado (é o mesmo caminho de produção).
  const inbound = randomUUID();
  await pool.query(
    "insert into messages(id,organization_id,conversation_id,channel_session_id,contact_id,type,direction,body) values($1,$2,$3,$4,$5,'text','inbound','Quero ver os produtos')",
    [inbound, org, conversation, channel, contact],
  );
  const payload = {
    conversation_id: conversation,
    contact_id: contact,
    channel_session_id: channel,
    inbound_message_id: inbound,
    crm_event_id: randomUUID(),
  };
  const job = (
    await pool.query<JobRow>(
      "insert into job_queue(organization_id,contact_id,kind,status,locked_by,locked_at,payload,attempts) values($1,$2,'inbound_turn','running','catalog-origin',clock_timestamp(),$3,1) returning *,locked_at::text claim_acquired_at",
      [org, contact, payload],
    )
  ).rows[0]!;
  return { org, contact, conversation, channel, job, operation };
}

/** O produtor REAL congela o plano no job (2 produtos → 2 bolhas físicas). */
async function comPlanoCongelado(f: Fixture): Promise<Fixture> {
  const snapshot = await resolveAndSnapshotCatalogPresentation(pool, {
    organizationId: f.org,
    contactId: f.contact,
    jobId: f.job.id,
    claim: claimOfJob(f.job)!,
    agentOperation: f.operation,
    sendsAlreadyCounted: 0,
    maxSendsPerTurn: 10,
    orderedProductCodes: ["A", "B"],
  });
  expect(snapshot, JSON.stringify(snapshot)).toMatchObject({ ok: true });
  return f;
}

/** Uma bolha que ESTA execução já entregou, com a linha do ledger. */
async function bolhaNoLedger(
  f: Fixture,
  seq: number,
  status: "accepted" | "queued" = "accepted",
): Promise<void> {
  const msgId = randomUUID();
  await pool.query(
    "insert into messages(id,organization_id,conversation_id,channel_session_id,contact_id,type,direction,status,body,sent_via,sent_at,created_at) values($1,$2,$3,$4,$5,'text','outbound','sent',$6,'ai',now(),now())",
    [msgId, f.org, f.conversation, f.channel, f.contact, `bolha ${seq}`],
  );
  await pool.query(
    "insert into send_ledger(organization_id,contact_id,job_id,seq,body_hash,status,crm_message_id) values($1,$2,$3,$4,'h',$5,$6)",
    [f.org, f.contact, f.job.id, seq, status, msgId],
  );
}

async function passaDoLease(jobId: string): Promise<void> {
  await pool.query(`update job_queue set locked_at = ${ALEM_DO_LEASE} where id = $1`, [jobId]);
}

async function estado(jobId: string) {
  const { rows } = await pool.query<{
    status: string;
    attempts: number;
    locked_by: string | null;
    snapshot: unknown;
  }>(
    "select status, attempts, locked_by, catalog_presentation_snapshot as snapshot from job_queue where id = $1",
    [jobId],
  );
  return rows[0]!;
}

/** O que o worker faria ao re-claimar: a retomada retoma do plano persistido. */
async function retomaNoProximoClaim(f: Fixture) {
  const [claimed] = await claimJobs(pool, { workerId: "worker-B", maxConcurrency: 1 });
  expect(claimed?.id).toBe(f.job.id);
  const envios: Array<{ seq: number; body: string }> = [];
  const channel = {
    send: async (input: { seq: number; body: string }) => {
      envios.push({ seq: input.seq, body: input.body });
      return {
        kind: "sent" as const,
        idempotencyKey: `k-${input.seq}`,
        messageId: `m-${input.seq}`,
      };
    },
  } as never;
  // Sem os gates de produção: o que este caso mede é a FILA decidir devolver o
  // job (e o executor ver a bolha 1 já reconciliada). O gate tem casos próprios.
  const beforeSend = (async (args: { body: string; send: (body: string) => Promise<unknown> }) => ({
    status: "sent" as const,
    outcome: await args.send(args.body),
    trace: [],
  })) as never;
  const resumed = await withServiceJob(pool, claimed!, () =>
    resumePersistedCatalogPresentation(
      pool,
      claimed!,
      { workerId: "worker-B" },
      { conversationId: f.conversation, channelSessionId: f.channel },
      {
        channel,
        log,
        maxSendsPerTurn: 10,
        queuedRetryDelayMs: 1_000,
        respostaObsoletaTetoMs: 0,
        contracts: { beforeSend },
      },
    ),
  );
  return { resumed, envios };
}

describe("§1 a retomada do catálogo a meio caminho não vira 'done'", () => {
  it("item 1 `accepted`, item 2 por sair e lease vencido: o job volta para a fila e o item 2 SAI", async () => {
    const f = await comPlanoCongelado(await fixture());
    await bolhaNoLedger(f, 1);
    await passaDoLease(f.job.id);

    const reaped = await reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE });

    // ANTES do conserto: `{ revived: 0, dead: 0, concluidos: 1 }` — o ramo
    // `done` do #5973 fechava o job e as bolhas que faltavam não saíam.
    expect(reaped).toMatchObject({ revived: 1, concluidos: 0 });
    const depois = await estado(f.job.id);
    expect(depois.status).toBe("pending");
    expect(depois.snapshot).not.toBeNull();

    const { resumed, envios } = await retomaNoProximoClaim(f);
    // A retomada completa o plano: a bolha 1 é reconciliada (nada repetido) e a
    // 2 — a que o `done` mataria — é a única que chega ao canal.
    expect(resumed).toEqual({ handled: true, disposition: "completed" });
    expect(envios.map((e) => e.seq)).toEqual([2]);
    expect(envios[0]?.body).toContain("estoque organizado");
  });

  it("controle do #5973: turno que SÓ respondeu (sem retomada) continua fechando 'done'", async () => {
    const f = await fixture();
    await bolhaNoLedger(f, 1);
    await passaDoLease(f.job.id);

    const reaped = await reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE });

    expect(reaped).toMatchObject({ revived: 0, concluidos: 1 });
    expect((await estado(f.job.id)).status).toBe("done");
    // Nada é re-claimado: a resposta em dobro do #5973 não volta.
    expect(await claimJobs(pool, { workerId: "worker-B", maxConcurrency: 1 })).toEqual([]);
  });

  it("retomada COMPLETA (todas as bolhas do plano no ledger) fecha normalmente", async () => {
    const f = await comPlanoCongelado(await fixture());
    await bolhaNoLedger(f, 1);
    await bolhaNoLedger(f, 2);
    await passaDoLease(f.job.id);

    const reaped = await reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE });

    expect(reaped).toMatchObject({ revived: 0, concluidos: 1 });
    expect((await estado(f.job.id)).status).toBe("done");
  });

  it("lease vencido com plano congelado e NENHUMA bolha `accepted` mantém o comportamento atual", async () => {
    const f = await comPlanoCongelado(await fixture());
    await bolhaNoLedger(f, 1, "queued");
    await passaDoLease(f.job.id);

    const reaped = await reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE });

    // Nada foi entregue (`queued` é retido): o turno volta para a fila, como antes.
    expect(reaped).toMatchObject({ revived: 1, concluidos: 0 });
    expect((await estado(f.job.id)).status).toBe("pending");
  });

  it("plano congelado com snapshot corrompido não derruba o reaper", async () => {
    // O reaper roda no BOOT do worker: um jsonb fora de forma não pode fazer a
    // query inteira morrer (o worker não subiria).
    const f = await fixture();
    await pool.query(
      "update job_queue set catalog_presentation_snapshot = $2::jsonb where id = $1",
      [f.job.id, JSON.stringify({ schema_version: 1, sends_already_counted: "muitas", plan: {} })],
    );
    await bolhaNoLedger(f, 1);
    await passaDoLease(f.job.id);

    const reaped = await reapExpiredJobs(pool, { visibilityTimeoutMs: LEASE });

    // Sem progresso legível, vale a régua do #5973: já falou, não repete.
    expect(reaped).toMatchObject({ revived: 0, concluidos: 1 });
  });
});
