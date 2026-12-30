import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as ObsLogger from "@/lib/agent-engine/obs/logger";

/**
 * O TURNO INTEIRO, CONTRA POSTGRES DE VERDADE: o "Custo máximo por atendimento"
 * da versão publicada para o laço, e o cliente nunca fica sem próximo passo — ou
 * já tem a resposta, ou é avisado e uma pessoa assume.
 *
 * Harness de `parada-apos-envio-final.test.ts`. Cada chamada do laço custa 30
 * centavos (100 mil tokens de entrada no modelo da versão), e o limite escolhido é
 * 40. A versão publicada é imutável: o caso "dentro do limite" barateia a chamada em
 * vez de subir o limite, e o do padrão do banco publica outra versão.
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

const ORG = "c5c50000-0000-4000-8000-000000000001";
const CONTACT = "c5c50000-0000-4000-8000-000000000002";
const SESSION = "c5c50000-0000-4000-8000-000000000003";
const CONV = "c5c50000-0000-4000-8000-000000000004";
const AGENT = "c5c50000-0000-4000-8000-000000000006";
const VERSION = "c5c50000-0000-4000-8000-000000000007";
const VERSION_NO_PADRAO = "c5c50000-0000-4000-8000-000000000008";
const RESPOSTA = "Funcionamos de segunda a sexta, das 9h às 18h.";

let m: {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  queue: typeof Queue;
  createLogger: typeof ObsLogger.createLogger;
  createFakeRegistry: typeof Providers.createFakeRegistry;
};

const uso = (entrada: number) => ({
  inputTokens: { total: entrada, noCache: entrada, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
});
const CHECKPOINT = JSON.stringify({
  commitments: [],
  objections: [],
  next_action: null,
  rolling_summary: "turno de teste",
});
const texto = (t: string, entrada = 100_000) => ({
  content: [{ type: "text" as const, text: t }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage: uso(entrada),
  warnings: [],
});
const chamar = (toolName: string, input: Record<string, unknown>, entrada = 100_000) => ({
  content: [
    { type: "tool-call" as const, toolCallId: `c-${crypto.randomUUID()}`, toolName, input: JSON.stringify(input) },
  ],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage: uso(entrada),
  warnings: [],
});
type Resposta = ReturnType<typeof texto> | ReturnType<typeof chamar>;

let enviados: string[] = [];
let chamadasComFerramentas = 0;
let fechamento = CHECKPOINT;

/** A N-ésima chamada COM ferramentas recebe `roteiro[N-1]`; sem ferramentas, o checkpoint. */
function modelo(roteiro: Resposta[]) {
  return async (opts: { tools?: unknown[] }) => {
    if ((opts.tools ?? []).length === 0) return texto(fechamento, 1);
    chamadasComFerramentas += 1;
    return roteiro[chamadasComFerramentas - 1] ?? texto("fim");
  };
}

async function turno(roteiro: Resposta[], maxAttempts = 1): Promise<{ jobId: string; erro: Error | null }> {
  const msgId = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered','bom dia, qual o horário de vocês?','external_device', now())`,
    [msgId, ORG, CONV, SESSION, CONTACT],
  );
  const { job } = await m.queue.enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTACT,
    payload: {
      conversation_id: CONV,
      contact_id: CONTACT,
      channel_session_id: SESSION,
      inbound_message_id: msgId,
      crm_event_id: crypto.randomUUID(),
    },
    maxAttempts,
  });
  const [claimed] = await m.queue.claimJobs(pool, { workerId: "custo", maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  const handler = m.createInboundTurnHandler(deps(roteiro));
  const erro = await handler(claimed!, pool, { workerId: "custo" }).then(
    () => null,
    (e: Error) => e,
  );
  return { jobId: job.id, erro };
}

function deps(roteiro: Resposta[]): InboundTurn.InboundTurnDeps {
  return {
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "fake" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
      queuedRetryDelayMs: 1000,
      breaker: {
        exactFailureWarn: 2,
        exactFailureBlock: 5,
        sameToolFailureWarn: 3,
        sameToolFailureHalt: 8,
        noProgressWarn: 3,
        noProgressBlock: 5,
      },
    },
    log: m.createLogger(),
    registry: m.createFakeRegistry(modelo(roteiro) as never),
    channel: () =>
      ({
        channel: "captura",
        send: async (i: { body: string }) => {
          enviados.push(i.body);
          return { kind: "sent" as const, idempotencyKey: `k${enviados.length}`, messageId: `m${enviados.length}` };
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    // Terça, 15h BRT: dentro da janela anti-ban — sem isto o `pacing` vetaria.
    clock: () => new Date("2026-07-28T18:00:00Z"),
    sleep: async () => {},
  };
}

beforeAll(async () => {
  m = {
    createInboundTurnHandler: (await import("@/lib/agent-engine/agent/inbound-turn")).createInboundTurnHandler,
    queue: await import("@/lib/agent-engine/queue/queue"),
    createLogger: (await import("@/lib/agent-engine/obs/logger")).createLogger,
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'custo-por-atendimento','Custo Por Atendimento','Custo Por Atendimento') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'custo-por-atendimento-session','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt)
     values ($1, $2, 'Agente com limite', 'system') on conflict (id) do nothing`,
    [AGENT, ORG],
  );
  await pool.query(
    `insert into ai_agent_versions
       (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status,
        cost_budget_cents)
     values ($1, $2, $3, 1, 'system', 'anthropic', 'claude-sonnet-4-6', $4, 'published', 40)
     on conflict (id) do nothing`,
    [VERSION, ORG, AGENT, SESSION],
  );
  await pool.query(
    `with v as (
       insert into playbook_versions (organization_id, layer, content)
       select null, 'platform', E'## Identidade\nAssistente de teste.'
       where not exists (select 1 from playbook_pointers where organization_id is null and layer = 'platform')
       returning id)
     insert into playbook_pointers (organization_id, layer, version_id)
     select null, 'platform', id from v`,
  );
});

beforeEach(async () => {
  enviados = [];
  chamadasComFerramentas = 0;
  fechamento = CHECKPOINT;
  await pool.query("update ai_agents set published_version_id = $1 where id = $2", [VERSION, AGENT]);
  for (const tabela of [
    "messages",
    "send_ledger",
    "outbound_copies",
    "agent_inbox_items",
    "cron_jobs",
    "job_queue",
    "conversations",
    "contacts",
  ]) {
    await pool.query(`delete from ${tabela} where organization_id = $1`, [ORG]);
  }
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number, force_human)
     values ($1,$2,'Cliente do limite','+5511900000777', false)`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [CONV, ORG, CONTACT, SESSION],
  );
});

afterAll(async () => {
  await pool.end();
});

async function estado(jobId: string) {
  const [contato, central, traco] = await Promise.all([
    pool.query<{ force_human: boolean }>("select force_human from contacts where id = $1", [CONTACT]),
    pool.query<{ kind: string; title: string }>(
      "select kind, title from agent_inbox_items where organization_id = $1",
      [ORG],
    ),
    pool.query<{ status: string; abort_reason: string | null }>(
      "select status, abort_reason from agent_turn_traces where job_id = $1",
      [jobId],
    ),
  ]);
  return { comPessoa: contato.rows[0]?.force_human, central: central.rows, traco: traco.rows };
}

const CONSULTA = (entrada?: number) => chamar("read_lead_note", { slug: "nao-existe" }, entrada);

describe("custo máximo por atendimento, no turno que atende o cliente", () => {
  it("chega ao limite sem ter respondido: para, avisa o cliente e passa para uma pessoa", async () => {
    const { jobId, erro } = await turno([CONSULTA(), CONSULTA(), CONSULTA(), CONSULTA()]);

    expect(chamadasComFerramentas, "o laço passou do limite").toBe(2);
    expect((erro as { terminal?: boolean } | null)?.terminal, "a fila não pode repetir o gasto").toBe(true);
    expect(enviados, "o cliente ficou sem nenhuma palavra").toHaveLength(1);
    const e = await estado(jobId);
    expect(e.comPessoa).toBe(true);
    expect(e.central).toContainEqual({
      kind: "handoff",
      title: "Custo máximo por atendimento atingido — assumir a conversa",
    });
    expect(e.traco).toEqual([{ status: "failed", abort_reason: "cost_budget_exceeded" }]);
  });

  it("chega ao limite depois de responder: a conversa segue com a IA, e a Central avisa", async () => {
    const { jobId, erro } = await turno(
      [
        chamar("send_message", { body: "Funcionamos de segunda a sexta, das 9h às 18h." }),
        CONSULTA(),
        CONSULTA(),
      ],
    );

    expect(erro).toBeNull();
    expect(chamadasComFerramentas).toBe(2);
    expect(enviados).toEqual(["Funcionamos de segunda a sexta, das 9h às 18h."]);
    const e = await estado(jobId);
    expect(e.comPessoa).toBe(false);
    expect(e.central.map((i) => i.title)).toEqual(["A IA parou no custo máximo depois de responder"]);
    expect(e.traco).toEqual([{ status: "completed", abort_reason: "cost_budget_exceeded" }]);
  });

  it("dentro do limite, nada muda", async () => {
    const { jobId, erro } = await turno(
      [
        CONSULTA(10_000),
        chamar("send_message", { body: "Funcionamos de segunda a sexta, das 9h às 18h." }, 10_000),
        texto("fim", 10_000),
      ],
    );

    expect(erro).toBeNull();
    expect(chamadasComFerramentas).toBe(3);
    expect(enviados).toHaveLength(1);
    const e = await estado(jobId);
    expect(e.comPessoa).toBe(false);
    expect(e.central).toEqual([]);
    expect(e.traco).toEqual([{ status: "completed", abort_reason: null }]);
  });

  it("tentativa nova de um job que já respondeu: encerra sem avisar o cliente nem chamar uma pessoa", async () => {
    fechamento = "isto não é o fechamento pedido";
    const { jobId, erro } = await turno([chamar("send_message", { body: RESPOSTA }), CONSULTA()], 3);
    expect(erro, "a primeira tentativa precisa falhar no fechamento").not.toBeNull();
    expect((erro as { terminal?: boolean }).terminal).not.toBe(true);
    const depoisDaPrimeira = chamadasComFerramentas;
    // O canal deste harness é falso: o que o adaptador real grava no envio aceito entra aqui.
    await pool.query(
      `with m as (
         insert into messages (organization_id, conversation_id, channel_session_id, contact_id,
           type, direction, status, body, sent_via, sent_at)
         values ($1,$2,$3,$4,'text','outbound','sent',$5,'ai', now())
         returning id)
       insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id)
       select $1, $4, $6, 1, 'hash', 'accepted', id from m`,
      [ORG, CONV, SESSION, CONTACT, RESPOSTA, jobId],
    );

    const { rows } = await pool.query("select * from job_queue where id = $1", [jobId]);
    const segunda = await m
      .createInboundTurnHandler(deps([]))(rows[0], pool, { workerId: "custo" })
      .then(() => null, (e: Error) => e);

    expect(segunda).toBeNull();
    expect(chamadasComFerramentas, "o limite recusa antes de chamar o modelo").toBe(depoisDaPrimeira);
    expect(enviados).toEqual([RESPOSTA]);
    const e = await estado(jobId);
    expect(e.comPessoa).toBe(false);
    expect(e.central.map((i) => i.title)).toEqual(["A IA parou no custo máximo depois de responder"]);
  });

  it("com o padrão que ninguém escolheu, só avisa: a IA responde e a conversa segue", async () => {
    await pool.query(
      `insert into ai_agent_versions
         (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status)
       values ($1, $2, $3, 2, 'system', 'anthropic', 'claude-sonnet-4-6', $4, 'draft')`,
      [VERSION_NO_PADRAO, ORG, AGENT, SESSION],
    );
    await pool.query("update ai_agent_versions set status = 'archived' where id = $1", [VERSION]);
    await pool.query("update ai_agent_versions set status = 'published' where id = $1", [VERSION_NO_PADRAO]);
    await pool.query("update ai_agents set published_version_id = $1 where id = $2", [VERSION_NO_PADRAO, AGENT]);

    const { jobId, erro } = await turno([
      CONSULTA(),
      CONSULTA(),
      chamar("send_message", { body: RESPOSTA }),
      texto("fim"),
    ]);

    expect(erro).toBeNull();
    expect(enviados).toEqual([RESPOSTA]);
    const e = await estado(jobId);
    expect(e.comPessoa).toBe(false);
    expect(e.central.map((i) => i.title)).toEqual(["Um atendimento deste agente passou de 50 centavos de dólar"]);
    expect(e.traco).toEqual([{ status: "completed", abort_reason: null }]);
  });
});
