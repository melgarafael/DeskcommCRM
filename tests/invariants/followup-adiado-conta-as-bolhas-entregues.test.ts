/**
 * #6130 — quantas bolhas do passo já saíram, contadas no Postgres de verdade.
 *
 * O adiamento cria um job de id novo, e o ledger é `unique (job_id, seq)`: o job
 * novo só não reenvia porque o payload leva esta contagem. A régua é o SQL.
 */
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { contarBolhasEntregues } from "@/lib/agent-engine/agent/followup-turn";

import { seedGov, GOV_ORG, GOV_SESSION } from "./gov-helpers";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 3,
});

const contato = randomUUID();
const conversa = randomUUID();
const sessaoOficial = randomUUID();
const conversaOficial = randomUUID();

beforeAll(async () => {
  await seedGov();
  await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'Cliente do fluxo')", [
    contato,
    GOV_ORG,
  ]);
  await pool.query(
    `insert into conversations(id,organization_id,contact_id,channel_session_id,channel,status)
     values($1,$2,$3,$4,'whatsapp','open')`,
    [conversa, GOV_ORG, contato, GOV_SESSION],
  );
  await pool.query(
    `insert into channel_sessions(id,organization_id,provider,meta_phone_number_id,meta_waba_id,status,webhook_secret_encrypted)
     values($1,$2,'meta_cloud','613001','613002','WORKING','\\x00'::bytea)`,
    [sessaoOficial, GOV_ORG],
  );
  await pool.query(
    `insert into conversations(id,organization_id,contact_id,channel_session_id,channel,status)
     values($1,$2,$3,$4,'whatsapp','open')`,
    [conversaOficial, GOV_ORG, contato, sessaoOficial],
  );
});

afterAll(async () => {
  await pool.end();
});

async function job(): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into job_queue (id, organization_id, contact_id, kind, payload, status, attempts)
     values ($1,$2,$3,'inbound_turn','{}','done',1)`,
    [id, GOV_ORG, contato],
  );
  return id;
}

async function bolha(jobId: string, seq: number, status: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into send_ledger (id, organization_id, contact_id, job_id, seq, body_hash, status)
     values ($1,$2,$3,$4,$5,'hash',$6)`,
    [id, GOV_ORG, contato, jobId, seq, status],
  );
  return id;
}

const contar = (jobId: string, payload: Record<string, unknown> = {}) =>
  contarBolhasEntregues(pool, { tenantId: GOV_ORG, jobId, payload });

it("conta a entregue, e para na primeira que não saiu", async () => {
  const id = await job();
  expect(await contar(id)).toBe(0);
  await bolha(id, 1, "accepted");
  await bolha(id, 2, "accepted");
  await bolha(id, 3, "failed");
  expect(await contar(id)).toBe(2);
});

const ESPERA_O_CANAL = { queued_reason: "channel_session_not_working" };

// `queued` só conta quando a mensagem já pode ter saído ou alguém vai reenviá-la.
it.each([
  ["texto que espera o canal por QR: o vigia manda", 1, { metadata: ESPERA_O_CANAL }],
  ["envio em voo, sem marca de espera", 1, { metadata: {} }],
  ["o provedor já a aceitou", 1, { metadata: ESPERA_O_CANAL, oficial: true, externalId: "ext" }],
  ["o canal pediu para desacelerar: o reenvio manda", 1, { metadata: { queued_reason: "zernio_throttled" }, oficial: true }],
  ["texto que espera o canal oficial: ninguém manda", 0, { metadata: ESPERA_O_CANAL, oficial: true }],
  ["mídia com legenda que espera o canal por QR: o vigia só manda o texto", 0, { metadata: ESPERA_O_CANAL, type: "image" }],
  ["mídia sem legenda que espera o canal por QR: o vigia pula", 0, { metadata: ESPERA_O_CANAL, type: "image", body: null }],
  ["adiada pela agenda: só o mesmo job a leva", 0, { metadata: { adiado_sem_envio: "agenda" } }],
] as const)("mensagem `queued` — %s", async (_caso, esperado, linha) => {
  const { metadata, oficial, externalId, type, body } = {
    oficial: false,
    externalId: null,
    type: "text",
    body: "Oi",
    ...linha,
  };
  const id = await job();
  const chave = await bolha(id, 1, "queued");
  await pool.query(
    `insert into messages(id,organization_id,conversation_id,contact_id,channel_session_id,direction,type,status,body,sent_via,metadata,external_id)
     values($1,$2,$3,$4,$5,'outbound',$6,'queued',$7,'ai',$8::jsonb,$9)`,
    [
      chave,
      GOV_ORG,
      oficial ? conversaOficial : conversa,
      contato,
      oficial ? sessaoOficial : GOV_SESSION,
      type,
      body,
      JSON.stringify(metadata),
      externalId && `${externalId}-${chave}`,
    ],
  );
  expect(await contar(id)).toBe(esperado);
});

it("conta a mensagem entregue cujo ledger ficou em `requested` por causa de um crash", async () => {
  const id = await job();
  const chave = await bolha(id, 1, "requested");
  expect(await contar(id)).toBe(0);
  await pool.query(
    `insert into messages(id,organization_id,conversation_id,contact_id,channel_session_id,direction,type,status,body,sent_via)
     values($1,$2,$3,$4,$5,'outbound','text','sent','Oi','ai')`,
    [chave, GOV_ORG, conversa, contato, GOV_SESSION],
  );
  expect(await contar(id)).toBe(1);
});

it("soma as dos jobs anteriores com as deste, sem ler as de outro job", async () => {
  const anterior = await job();
  await bolha(anterior, 1, "accepted");
  const novo = await job();
  expect(await contar(novo, { bolhas_ja_entregues: 1 })).toBe(1);
  await bolha(novo, 2, "accepted");
  expect(await contar(novo, { bolhas_ja_entregues: 1 })).toBe(2);
});
