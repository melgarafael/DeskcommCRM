import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { loadOperatorEvidence, validateOperatorStateEvidence } from "@/lib/agent-engine/agent/operator-evidence";
import { replyFixture } from "../support/autonomia-fixture";
import { seedGov } from "./gov-helpers";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
const organizacoes: string[] = [];
const texto = "Prefiro a opção azul.";
const limites = { historyMessageWindow: 10, historyTokenWindow: 1000, pipelineIds: [] };

async function atendimentoComFonte() {
  const { org, contact, channel, conversation, boundary } = await replyFixture(pool);
  organizacoes.push(org);
  const mensagem = randomUUID();
  const job = randomUUID();
  await pool.query(
    `insert into messages(id, organization_id, contact_id, conversation_id, channel_session_id,
      type, direction, status, sent_via, body, sent_at, service_revision, demanda_id)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered','external_device',$6,now(),$7,$8)`,
    [mensagem, org, contact, conversation, channel, texto, boundary.service_revision, boundary.demanda_id],
  );
  await pool.query("insert into job_queue(id, organization_id, contact_id, kind) values ($1,$2,$3,'inbound_turn')", [job, org, contact]);
  await pool.query(
    `insert into lead_checkpoints(organization_id, contact_id, job_id, conversation_id,
      service_revision, demanda_id, demanda_revision) values ($1,$2,$3,$4,$5,$6,$7)`,
    [org, contact, job, conversation, boundary.service_revision, boundary.demanda_id, boundary.demanda_revision],
  );
  return { ids: { tenantId: org, leadId: contact, conversationId: conversation, originJobId: job }, mensagem };
}

beforeAll(() => { seedGov(); });
afterAll(async () => {
  try {
    await pool.query("delete from organizations where id = any($1::uuid[])", [organizacoes]);
  } finally {
    await pool.end();
  }
});

it("a mesma fala em duas organizações só autoriza a referência do próprio atendimento", async () => {
  const a = await atendimentoComFonte();
  const b = await atendimentoComFonte();
  const fonteA = await loadOperatorEvidence(pool, a.ids, limites);
  const fonteB = await loadOperatorEvidence(pool, b.ids, limites);
  if (!fonteA.ok || !fonteB.ok) throw new Error("Os dois atendimentos precisam ter fontes válidas.");
  expect(fonteA.messages.map((m) => m.id)).toEqual([a.mensagem]);
  expect(fonteB.messages.map((m) => m.id)).toEqual([b.mensagem]);

  const proposta = (id: string) => ({
    qualification: { need: texto },
    evidence: [{ message_id: id, quote: texto }],
  });
  expect(validateOperatorStateEvidence(proposta(a.mensagem), fonteA).ok).toBe(true);
  expect(validateOperatorStateEvidence(proposta(b.mensagem), fonteB).ok).toBe(true);
  expect(validateOperatorStateEvidence(proposta(b.mensagem), fonteA)).toMatchObject({
    ok: false, error: { code: "invalid_evidence" },
  });
  for (const ids of [
    { ...a.ids, tenantId: b.ids.tenantId },
    { ...a.ids, originJobId: b.ids.originJobId },
  ]) {
    expect(await loadOperatorEvidence(pool, ids, limites)).toEqual({
      ok: false, reason: "source_checkpoint_unavailable",
    });
  }
});
