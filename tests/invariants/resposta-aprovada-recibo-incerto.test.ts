import { claimJobs, reapExpiredJobs } from '@/lib/agent-engine/queue/queue';
import { meetPgSupabase } from "../support/meet-pg-supabase";
import { ehVistoAzul } from "../support/waha-visto-azul";
import { createAdminClient } from "@/lib/supabase/admin";
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
import { createApprovedReplyHandler } from "@/lib/agent-engine/agent/approved-reply";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { seedGov, GOV_AGENT_A, GOV_AGENT_B, GOV_VIEWER } from "./gov-helpers";
import { criarOrigemDeFollowup } from "./followup-service-origin";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 6,
});
beforeAll(() => seedGov());
afterAll(() => pool.end());

async function fixture() {
  const org = randomUUID(), contact = randomUUID(), agent = randomUUID(), version = randomUUID();
  await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Replies','Replies')", [org]);
  for (const [user, role] of [[GOV_AGENT_A, "agent"], [GOV_AGENT_B, "agent"], [GOV_VIEWER, "viewer"]])
    await pool.query("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,$3,now())", [org, user, role]);
  await pool.query("insert into contacts(id,organization_id,name) values($1,$2,'Contato')", [contact, org]);
  const boundary = await criarOrigemDeFollowup(pool, org, contact), conversation = boundary.conversation_id;
  await pool.query("update conversations set assigned_to_user_id=$1 where organization_id=$2 and id=$3", [GOV_AGENT_A, org, conversation]);
  const channel = (await pool.query("select channel_session_id from conversations where organization_id=$1 and id=$2", [org, conversation])).rows[0].channel_session_id;
  await pool.query("insert into ai_agents(id,organization_id,name,system_prompt,operation_mode) values($1,$2,'Assistente','Ajude com informações confirmadas.','assisted')", [agent, org]);
  await pool.query("insert into ai_agent_versions(id,organization_id,agent_id,version_number,system_prompt,provider,model,channel_session_id,status) values($1,$2,$3,1,'Ajude com informações confirmadas.','anthropic','test-model',$4,'published')", [version, org, agent, channel]);
  await pool.query("update ai_agents set published_version_id=$1 where organization_id=$2 and id=$3", [version, org, agent]);
  return { org, contact, agent, version, conversation, channel, boundary };
}
type F = Awaited<ReturnType<typeof fixture>>;
async function begin(f: F) {
  return (await pool.query("select * from fn_reply_begin($1,$2,$3,$4,$5)", [f.org, f.conversation, f.agent, f.version, randomUUID()])).rows[0];
}
async function pending(f: F) {
  const d = await begin(f);
  await pool.query("update ai_reply_drafts set status='pending',original_body='Olá',edited_body='Olá' where organization_id=$1 and id=$2", [f.org, d.id]);
  return d;
}
async function asUser(user: string | null, sql: string, args: unknown[]) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(user ? "set local role authenticated" : "set local role anon");
    await c.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: user, role: user ? "authenticated" : "anon", aal: "aal1" })]);
    const r = await c.query(sql, args);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally { c.release(); }
}
async function approve(f: F, d: Record<string, unknown>) {
  return (await asUser(GOV_AGENT_A, "select fn_reply_action($1,$2,$3,'approve',$4,null) as job", [f.org, d.id, String(d.revision), "Olá"])).rows[0].job as string;
}
async function claim(f: F, job: string) {
  await pool.query("update job_queue set status='running',locked_by='reply-test',locked_at='2026-09-07 12:00:00.123456+00',attempts=1 where organization_id=$1 and id=$2", [f.org, job]);
  return "2026-09-07 12:00:00.123456+00";
}
async function setup() {
  const f = await fixture();
  await pool.query("update contacts set phone_number='+5531998765432',force_human=true where id=$1", [f.contact]);
  await pool.query("insert into channel_knobs(organization_id,channel_session_id,throttle_ms,jitter_max_ms,window_start_hour,window_end_hour) values($1,$2,0,0,0,24)", [f.org, f.channel]);
  const d = await pending(f), jid = await approve(f, d), acquired = await claim(f, jid);
  const job = (await pool.query("select *,locked_at::text claim_acquired_at from job_queue where id=$1", [jid])).rows[0];
  return { f, d, job, acquired };
}

it("duas falhas antes do commit, retomada real da fila: um POST e receipt_uncertain", async () => {
  const s = await setup();
  let posts = 0;
  let receiptAttempts = 0;
  const receiver = createServer(async (req, res) => {
    if (ehVistoAzul(req.url)) { res.end("{}"); return; }
    if (req.method === "GET") { res.end(JSON.stringify({ numberExists: true, chatId: "5531998765432@c.us" })); return; }
    for await (const _ of req) {}
    posts++;
    const external = "receipt-" + s.job.id;
    // O callback `message.sent` do mesmo envio já chegou antes do recibo. A
    // linha é o eco que a transação vai fundir; a fonte é automation.
    await pool.query(
      `insert into messages(organization_id,conversation_id,contact_id,channel_session_id,direction,type,body,status,sent_via,external_id,sent_at)
       values($1,$2,$3,$4,'outbound','text','Olá','sent','automation',$5,now())`,
      [s.f.org, s.f.conversation, s.f.contact, s.f.channel, external],
    );
    res.end(JSON.stringify({ id: external }));
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  const a = receiver.address();
  if (!a || typeof a === "string") throw Error("receiver");
  const url = process.env.WAHA_API_BASE_URL, key = process.env.WAHA_API_KEY;
  process.env.WAHA_API_BASE_URL = `http://127.0.0.1:${a.port}`;
  process.env.WAHA_API_KEY = "test-receiver";
  const db = meetPgSupabase(pool);
  const deliveryDb = new Proxy(db.client, {
    get(target, prop) {
      if (prop === "rpc") return async (name: string, args: Record<string, unknown>) => {
        if (name === "fn_reply_record_receipt") {
          receiptAttempts++;
          throw Error("receipt_failed_before_commit");
        }
        return target.rpc(name, args);
      };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  vi.mocked(createAdminClient).mockReturnValue(deliveryDb as never);
  const run = () => createApprovedReplyHandler({
    crmCfg: { supabase: deliveryDb },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    sleep: async () => {},
  })(s.job, pool);
  try {
    await run();
    // Primeira execução: uma mensagem saiu; a transação falhou duas vezes
    // (o retry do mesmo callback comprovou que não commitou).
    expect(posts).toBe(1);
    expect(receiptAttempts).toBe(2);
    const ledger = (await pool.query("select status,last_error from send_ledger where organization_id=$1 and job_id=$2 and seq=1", [s.f.org, s.job.id])).rows[0];
    expect(ledger).toMatchObject({ last_error: "approved_reply_receipt_persistence_uncertain" });
    const callback = (await pool.query("select id,status,sent_via,external_id from messages where organization_id=$1 and sent_via='automation' and external_id=$2", [s.f.org, "receipt-" + s.job.id])).rows[0];
    expect(callback).toMatchObject({ status: "sent", external_id: "receipt-" + s.job.id });
    // O job continua recuperável (retry/queued), não 'done'. Deixe-o ser
    // realmente reclamado pela fila; se estiver running, o reaper devolve.
    await reapExpiredJobs(pool, { visibilityTimeoutMs: 1 });
    // O `fn_reply_settle('retry')` agenda um run_after curto; para a prova
    // determinística, vence o prazo sem sleep: a fila real ainda faz o claim.
    await pool.query("update job_queue set run_after=now() where id=$1", [s.job.id]);
    const next = (await claimJobs(pool, { workerId: "retry-worker", maxConcurrency: 20, batchSize: 20 })).find((j) => j.id === s.job.id);
    expect(next, "job deve voltar a ser reclamado").toBeDefined();
    s.job = next!;
    const before = posts;
    await run();
    expect(posts).toBe(before);
    expect(receiptAttempts).toBe(2);
    const finalJob = (await pool.query("select status,last_error from job_queue where organization_id=$1 and id=$2", [s.f.org, s.job.id])).rows[0];
    expect(finalJob).toMatchObject({ status: "failed", last_error: "receipt_uncertain" });
  } finally {
    if (url === undefined) delete process.env.WAHA_API_BASE_URL; else process.env.WAHA_API_BASE_URL = url;
    if (key === undefined) delete process.env.WAHA_API_KEY; else process.env.WAHA_API_KEY = key;
    receiver.closeAllConnections();
    await new Promise<void>((r) => receiver.close(() => r()));
  }
});
