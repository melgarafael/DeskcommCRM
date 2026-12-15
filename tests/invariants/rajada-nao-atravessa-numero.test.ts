import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as Debounce from "@/lib/agent-engine/edge/crm/debounce";
import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as ObsLogger from "@/lib/agent-engine/obs/logger";

/**
 * #5926(a) — a mensagem que chega num SEGUNDO número do mesmo contato fica sem
 * resposta.
 *
 * O dreno decide a carona olhando `organization_id` + `contact_id`
 * (`SQL_JOB_PARA_COALESCER`, `debounce.ts:71-77`). O contato tem uma conversa por
 * número (`uniq_conversations_1to1_per_contact_session`, `baseline.sql:5002`),
 * então a mensagem do número 2 viaja de carona no job do número 1, o evento dela
 * vira `done` e nenhum turno é criado para a conversa 2 — o turno lê só
 * `payload.conversation_id`, que é o do número 1.
 *
 * A régua tem de ser por CONVERSA. Esta suíte mede as três coisas juntas, porque
 * separá-las foi o que deixou o defeito passar:
 *   1. dois números dentro do debounce: DOIS turnos, um por conversa (§1);
 *   2. mesma conversa: continua UM turno, e a janela anda (§2) — o debounce não
 *      pode regredir para "zero coalescência";
 *   3. rajada de 45 s no MESMO número continua virando um job, e a mensagem
 *      seguinte ao teto abre turno novo (§3);
 *   4. a PORTA: o turno de cada número responde na conversa dele (§4).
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

const ORG = "eee20000-0000-4000-8000-000000000001";
const CONTACT = "eee20000-0000-4000-8000-000000000002";
/** Número 1 do contato. */
const SESSION_1 = "eee20000-0000-4000-8000-000000000003";
const CONV_1 = "eee20000-0000-4000-8000-000000000004";
/** Número 2 do MESMO contato: outra sessão, outra conversa. */
const SESSION_2 = "eee20000-0000-4000-8000-000000000005";
const CONV_2 = "eee20000-0000-4000-8000-000000000006";

/** O debounce medido na issue e o teto da rajada da instalação. */
const DEBOUNCE_MS = 8_000;
const TETO_MS = 45_000;

type Modules = {
  decidir: typeof Debounce.decidirRajada;
  queue: typeof Queue;
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  createLogger: typeof ObsLogger.createLogger;
  createFakeRegistry: typeof Providers.createFakeRegistry;
};
let m: Modules;

let enviados = 0;
/** Em que conversa cada bolha saiu, na ordem dos envios. */
let envios: string[] = [];

/** Enfileira o turno de uma mensagem de uma conversa, como o dreno faz. */
async function enfileiraTurno(conv: string, sessao: string, runAfter?: Date) {
  const msgId = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered','oi','external_device','2026-09-24T14:00:00-03:00','2026-09-24T14:00:00-03:00')`,
    [msgId, ORG, conv, sessao, CONTACT],
  );
  const { job } = await m.queue.enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTACT,
    payload: {
      conversation_id: conv,
      contact_id: CONTACT,
      channel_session_id: sessao,
      inbound_message_id: msgId,
      crm_event_id: crypto.randomUUID(),
    },
    maxAttempts: 3,
    ...(runAfter === undefined ? {} : { runAfter }),
  });
  return { job, msgId };
}

/** O que o dreno faria com a mensagem que acabou de chegar neste número. */
function decide(conv: string) {
  return m.decidir(
    pool,
    { organizationId: ORG, contactId: CONTACT, conversationId: conv },
    DEBOUNCE_MS,
    Date.now(),
    undefined,
    TETO_MS,
  );
}

async function jobsPorConversa(): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ conversa: string; n: string }>(
    `select payload->>'conversation_id' as conversa, count(*)::text as n
       from job_queue where organization_id = $1 and kind = 'inbound_turn'
      group by 1 order by 1`,
    [ORG],
  );
  return Object.fromEntries(rows.map((r) => [r.conversa, Number(r.n)]));
}

const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function montaHandler() {
  return m.createInboundTurnHandler({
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
    registry: m.createFakeRegistry((async () => {
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              commitments: [],
              objections: [],
              next_action: null,
              rolling_summary: "turno de teste",
            }),
          },
          {
            type: "tool-call" as const,
            toolCallId: "c1",
            toolName: "send_message",
            input: JSON.stringify({ body: "Oi! Como posso ajudar?" }),
          },
        ],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage: USO,
        warnings: [],
      };
    }) as never),
    channel: () =>
      ({
        channel: "captura",
        send: async (input: { conversationId: string }) => {
          enviados += 1;
          envios.push(input.conversationId);
          return { kind: "sent" as const, idempotencyKey: `k${enviados}`, messageId: `m${enviados}` };
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => new Date("2026-07-28T18:00:00Z"),
    sleep: async () => {},
  });
}

/** Claima e roda o turno do job, como o worker faz. */
async function rodaTurno(jobId: string): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `select id from job_queue where id = $1`,
    [jobId],
  );
  expect(rows[0]?.id).toBe(jobId);
  const claimados = await m.queue.claimJobs(pool, { workerId: "carona", maxConcurrency: 1 });
  const claimed = claimados.find((j) => j.id === jobId) ?? claimados[0];
  expect(claimed?.id).toBe(jobId);
  await montaHandler()(claimed!, pool, { workerId: "carona" });
  await m.queue.completeJob(pool, claimed!.id, "carona", undefined, claimed!.claim_acquired_at);
}

beforeAll(async () => {
  m = {
    decidir: (await import("@/lib/agent-engine/edge/crm/debounce")).decidirRajada,
    queue: await import("@/lib/agent-engine/queue/queue"),
    createInboundTurnHandler: (await import("@/lib/agent-engine/agent/inbound-turn"))
      .createInboundTurnHandler,
    createLogger: (await import("@/lib/agent-engine/obs/logger")).createLogger,
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'rajada-por-conversa','Rajada','Rajada') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$3,'numero-1','WORKING','\\x00'::bytea), ($2,$3,'numero-2','WORKING','\\x00'::bytea)
     on conflict (id) do nothing`,
    [SESSION_1, SESSION_2, ORG],
  );
  await pool.query(
    `with v as (
       insert into playbook_versions (organization_id, layer, content)
       select null, 'platform', E'## Identidade\\nAssistente de teste.'
       where not exists (select 1 from playbook_pointers where organization_id is null and layer = 'platform')
       returning id)
     insert into playbook_pointers (organization_id, layer, version_id)
     select null, 'platform', id from v`,
  );
});

beforeEach(async () => {
  enviados = 0;
  envios = [];
  await pool.query("delete from send_ledger where organization_id = $1", [ORG]);
  await pool.query("delete from messages where organization_id = $1", [ORG]);
  await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  await pool.query("delete from conversations where organization_id = $1", [ORG]);
  await pool.query("delete from contacts where organization_id = $1", [ORG]);
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1,$2,'Contato de dois números','+5511999880999')`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false), ($5,$2,$3,$6,'ai_handling',false)`,
    [CONV_1, ORG, CONTACT, SESSION_1, CONV_2, SESSION_2],
  );
});

describe("§1 dois números do MESMO contato", () => {
  it("a mensagem do número 2 abre turno próprio em vez de viajar de carona no do número 1", async () => {
    // A mensagem do número 1 chegou agora e o job dela está dentro do debounce.
    const { job } = await enfileiraTurno(CONV_1, SESSION_1, new Date(Date.now() + DEBOUNCE_MS));

    const decisao = await decide(CONV_2);

    // ANTES do conserto: `{ tipo: 'coalescido', jobId: <job da conversa 1> }` —
    // o dreno marca o evento do número 2 como `done` e ninguém responde lá.
    expect(decisao).toMatchObject({ tipo: "enfileirar" });
    expect(JSON.stringify(decisao)).not.toContain(job.id);

    // O dreno enfileira o próprio turno (é o que `tipo: 'enfileirar'` manda).
    await enfileiraTurno(CONV_2, SESSION_2, (decisao as { runAfter?: Date }).runAfter);

    expect(await jobsPorConversa()).toEqual({ [CONV_1]: 1, [CONV_2]: 1 });
  });

  it("o job do número 1 não é esticado pela mensagem do número 2 (cada janela é da sua conversa)", async () => {
    const { job } = await enfileiraTurno(CONV_1, SESSION_1, new Date(Date.now() + 2_000));
    const antes = (await pool.query<{ run_after: string }>(
      `select run_after::text from job_queue where id = $1`,
      [job.id],
    )).rows[0]?.run_after;

    const decisao = await decide(CONV_2);
    expect(decisao).toMatchObject({ tipo: "enfileirar" });

    const depois = (await pool.query<{ run_after: string }>(
      `select run_after::text from job_queue where id = $1`,
      [job.id],
    )).rows[0]?.run_after;
    expect(depois).toBe(antes);
  });
});

describe("§2 mesma conversa: o debounce NÃO regride", () => {
  it("duas mensagens seguidas no MESMO número continuam coalescendo em UM job", async () => {
    const { job } = await enfileiraTurno(CONV_1, SESSION_1, new Date(Date.now() + DEBOUNCE_MS));

    const decisao = await decide(CONV_1);

    expect(decisao).toMatchObject({ tipo: "coalescido", jobId: job.id });
    // `runAfter` vazio = job já no teto; com folga, a janela anda.
    expect((decisao as { janelaEstendidaAte: Date | null }).janelaEstendidaAte).not.toBeNull();
    expect(await jobsPorConversa()).toEqual({ [CONV_1]: 1 });
  });

  it("job de outra conversa do contato não é candidato, mas o da própria é", async () => {
    await enfileiraTurno(CONV_2, SESSION_2, new Date(Date.now() + DEBOUNCE_MS));
    const { job } = await enfileiraTurno(CONV_1, SESSION_1, new Date(Date.now() + DEBOUNCE_MS));

    const naConversa1 = await decide(CONV_1);
    expect(naConversa1).toMatchObject({ tipo: "coalescido", jobId: job.id });
  });
});

describe("§3 rajada: o teto de 45 s continua respeitado", () => {
  it("quatro mensagens no mesmo número dentro do teto viram UM job; a seguinte abre turno novo", async () => {
    const { job } = await enfileiraTurno(CONV_1, SESSION_1, new Date(Date.now() + DEBOUNCE_MS));

    for (let i = 0; i < 3; i += 1) {
      expect(await decide(CONV_1)).toMatchObject({ tipo: "coalescido", jobId: job.id });
    }
    expect(await jobsPorConversa()).toEqual({ [CONV_1]: 1 });

    // Ancorado no teto: o job já nasceu há 46 s, e o `run_after` deslizante ficou
    // preso em `created_at + teto` — a geometria que a consulta vê em produção
    // quando o teto vence (as duas portas fecham e o turno é que nasce).
    await pool.query(
      `update job_queue
          set created_at = now() - interval '46 seconds',
              run_after = now() - interval '1 second'
        where id = $1`,
      [job.id],
    );
    expect(await decide(CONV_1)).toMatchObject({ tipo: "enfileirar" });
  });
});

describe("§4 a porta: cada número é respondido na sua conversa", () => {
  it("dois números dentro do debounce: DUAS respostas, uma em cada conversa", async () => {
    const um = await enfileiraTurno(CONV_1, SESSION_1, new Date(Date.now() + DEBOUNCE_MS));
    const decisao2 = await decide(CONV_2);
    expect(decisao2).toMatchObject({ tipo: "enfileirar" });
    const dois = await enfileiraTurno(CONV_2, SESSION_2, new Date(Date.now() + DEBOUNCE_MS));

    expect(await jobsPorConversa()).toEqual({ [CONV_1]: 1, [CONV_2]: 1 });

    // A janela dos dois jobs vence (o debounce passou) e os turnos rodam; o
    // claim é um por contato de cada vez.
    await pool.query(`update job_queue set run_after = now() where organization_id = $1`, [ORG]);

    // Uma resposta por turno — a contagem do canal, não a do histórico (o canal
    // de teste não é o CRM e não escreve em `messages`).
    const antes = enviados;
    await rodaTurno(um.job.id);
    const depoisDoPrimeiro = enviados;
    await rodaTurno(dois.job.id);

    expect(depoisDoPrimeiro - antes).toBe(1);
    expect(enviados - depoisDoPrimeiro).toBe(1);

    // E cada resposta saiu NA CONVERSA do job que a produziu: o alvo do envio é o
    // `conversation_id` do payload (é o que o turno lê), não o número de quem
    // disparou o lote.
    expect([...envios].sort()).toEqual([CONV_1, CONV_2].sort());
  });
});