import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as TurnoJaRespondido from "@/lib/agent-engine/agent/turno-ja-respondido";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as ObsLogger from "@/lib/agent-engine/obs/logger";

/**
 * #5876 — o turno que VIU duas mensagens responde às duas.
 *
 * O caso medido (v1.141.0, 08/12): "Bom dia" às 09:38:05 e "Teria esses
 * horários ainda ??" às 09:38:23. O turno do "Bom dia" já viu a 2ª
 * (`ultima_inbound_vista_em` = 09:38:23), mas a abertura mandava responder só à
 * mensagem do job: o agente cumprimentou, e o job da 2ª foi calado pela guarda
 * `ultimaInboundJaRespondida`, porque um turno que a viu tinha respondido.
 *
 * Três blocos, contra o banco:
 *   1. a LEITURA (`loadInboundsVistasDepoisDoJob`) traz o que veio depois da
 *      mensagem do job até a anotação, e nada fora disso;
 *   2. a COINCIDÊNCIA com a guarda: a mensagem que a guarda cala é uma das que
 *      a abertura mandou responder;
 *   3. a PORTA: o handler real de `inbound_turn` põe a 2ª mensagem no prompt.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
// O banco efêmero do `pnpm test:db`. Por campos, e não por connection string:
// o pré-voo do contribuidor trava qualquer `usuário:senha@` no diff.
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: PORT,
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 2,
});

const ORG = "eee58760-0000-4000-8000-000000000001";
const CONTACT = "eee58760-0000-4000-8000-000000000002";
const SESSION = "eee58760-0000-4000-8000-000000000003";
const CONV = "eee58760-0000-4000-8000-000000000004";
const OUTRA_CONV = "eee58760-0000-4000-8000-000000000005";
const OUTRA_SESSION = "eee58760-0000-4000-8000-000000000006";

type Modules = {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  loadInboundsVistasDepoisDoJob: typeof InboundTurn.loadInboundsVistasDepoisDoJob;
  regua: typeof TurnoJaRespondido;
  queue: typeof Queue;
  createLogger: typeof ObsLogger.createLogger;
  createFakeRegistry: typeof Providers.createFakeRegistry;
};
let m: Modules;

let prompts: string[] = [];

const T = (ss: string): string => `2026-12-08T09:38:${ss}-03:00`;
const BOM_DIA = "Bom dia";
const HORARIOS = "Teria esses horários ainda ??";

async function inbound(
  texto: string,
  em: string,
  opts: { conv?: string; type?: string } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  const conv = opts.conv ?? CONV;
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at)
     values ($1,$2,$3,$4,$5,$6,'inbound','delivered',$7,'external_device',$8,$8)`,
    [id, ORG, conv, conv === CONV ? SESSION : OUTRA_SESSION, CONTACT, opts.type ?? "text", texto, em],
  );
  return id;
}

/** Um turno de resposta: o job, o que ele anotou ter visto e, se vier, o envio. */
async function turno(opts: {
  vistoAte: string | null;
  envio?: { status: "accepted"; em: string };
}): Promise<string> {
  const jobId = crypto.randomUUID();
  const payload: Record<string, unknown> = { conversation_id: CONV };
  if (opts.vistoAte !== null) payload.ultima_inbound_vista_em = opts.vistoAte;
  await pool.query(
    `insert into job_queue (id, organization_id, contact_id, kind, payload, status, attempts)
     values ($1,$2,$3,'inbound_turn',$4,'done',1)`,
    [jobId, ORG, CONTACT, payload],
  );
  if (opts.envio) {
    const msgId = crypto.randomUUID();
    await pool.query(
      `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
         type, direction, status, body, sent_via, sent_at, created_at)
       values ($1,$2,$3,$4,$5,'text','outbound','sent','Bom dia! Como posso ajudar?','ai',$6,$6)`,
      [msgId, ORG, CONV, SESSION, CONTACT, opts.envio.em],
    );
    await pool.query(
      `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id)
       values ($1,$2,$3,1,'h',$4,$5)`,
      [ORG, CONTACT, jobId, opts.envio.status, msgId],
    );
  }
  return jobId;
}

const vistas = async (jobId: string, inboundMessageId: string): Promise<string[]> =>
  (
    await m.loadInboundsVistasDepoisDoJob(pool, {
      tenantId: ORG,
      conversationId: CONV,
      inboundMessageId,
      jobId,
    })
  ).map((v) => v.body);

const alvo = (jobId: string) => ({
  organizationId: ORG,
  contactId: CONTACT,
  conversationId: CONV,
  jobId,
});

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
    registry: m.createFakeRegistry((async (opcoes: { prompt: unknown }) => {
      prompts.push(JSON.stringify(opcoes.prompt));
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
        ],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: USO,
        warnings: [],
      };
    }) as never),
    channel: () =>
      ({
        channel: "captura",
        send: async () => ({ kind: "sent" as const, idempotencyKey: "k", messageId: "m" }),
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    // Dentro da janela anti-ban (7h-22h BRT), como os vizinhos.
    clock: () => new Date("2026-07-28T18:00:00Z"),
    sleep: async () => {},
  });
}

/** Enfileira, reivindica e roda o handler real para a inbound `msgId`. */
async function rodaHandler(msgId: string): Promise<string> {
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
    maxAttempts: 1,
  });
  const [claimed] = await m.queue.claimJobs(pool, { workerId: "abertura", maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  try {
    await montaHandler()(claimed!, pool, { workerId: "abertura" });
    await m.queue.completeJob(pool, claimed!.id, "abertura");
  } catch (err) {
    await m.queue.failJob(pool, claimed!.id, "abertura", err);
    throw err;
  }
  return job.id;
}

beforeAll(async () => {
  const turnoMod = await import("@/lib/agent-engine/agent/inbound-turn");
  m = {
    createInboundTurnHandler: turnoMod.createInboundTurnHandler,
    loadInboundsVistasDepoisDoJob: turnoMod.loadInboundsVistasDepoisDoJob,
    regua: await import("@/lib/agent-engine/agent/turno-ja-respondido"),
    queue: await import("@/lib/agent-engine/queue/queue"),
    createLogger: (await import("@/lib/agent-engine/obs/logger")).createLogger,
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'abertura-tudo','Abertura Tudo','Abertura Tudo') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'abertura-tudo-session','WORKING','\\x00'::bytea),
            ($3,$2,'abertura-tudo-outra','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG, OUTRA_SESSION],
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
  prompts = [];
  await pool.query("delete from send_ledger where organization_id = $1", [ORG]);
  await pool.query("delete from messages where organization_id = $1", [ORG]);
  await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  await pool.query("delete from conversations where organization_id = $1", [ORG]);
  await pool.query("delete from contacts where organization_id = $1", [ORG]);
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1,$2,'Tina de teste','+5511900005876')`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false), ($5,$2,$3,$6,'ai_handling',false)`,
    [CONV, ORG, CONTACT, SESSION, OUTRA_CONV, OUTRA_SESSION],
  );
});

describe("a leitura: o que o turno viu depois da mensagem do job", () => {
  it("o caso medido — o turno do 'Bom dia' viu a 2ª: ela vem para a abertura", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));
    await inbound(HORARIOS, T("23"));
    const job = await turno({ vistoAte: T("23") });
    expect(await vistas(job, bomDia)).toEqual([HORARIOS]);
  });

  it("várias, na ordem em que chegaram", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));
    await inbound("tudo bem?", T("10"));
    await inbound(HORARIOS, T("23"));
    const job = await turno({ vistoAte: T("23") });
    expect(await vistas(job, bomDia)).toEqual(["tudo bem?", HORARIOS]);
  });

  it("o que chegou depois da anotação não entra: tem turno próprio", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));
    await inbound(HORARIOS, T("23"));
    const job = await turno({ vistoAte: T("05") });
    expect(await vistas(job, bomDia)).toEqual([]);
  });

  it("o que veio antes da mensagem do job não entra", async () => {
    await inbound("mensagem anterior", T("01"));
    const bomDia = await inbound(BOM_DIA, T("05"));
    const job = await turno({ vistoAte: T("05") });
    expect(await vistas(job, bomDia)).toEqual([]);
  });

  it("reação e mensagem de outra conversa ficam fora", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));
    await inbound("👍", T("10"), { type: "reaction" });
    await inbound("de outro número", T("12"), { conv: OUTRA_CONV });
    await inbound(HORARIOS, T("23"));
    const job = await turno({ vistoAte: T("23") });
    expect(await vistas(job, bomDia)).toEqual([HORARIOS]);
  });

  it("job sem anotação (follow-up, job antigo): lista vazia", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));
    await inbound(HORARIOS, T("23"));
    const job = await turno({ vistoAte: null });
    expect(await vistas(job, bomDia)).toEqual([]);
  });
});

describe("a coincidência: o que a guarda cala, a abertura mandou responder", () => {
  it("o turno que viu a 2ª respondeu: a guarda cala o job dela, e ela estava na abertura", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));
    await inbound(HORARIOS, T("23"));
    const job = await turno({ vistoAte: T("23"), envio: { status: "accepted", em: T("37") } });

    const caladaPelaGuarda = await m.regua.ultimaInboundJaRespondida(pool, alvo(crypto.randomUUID()));
    expect(caladaPelaGuarda).toBe(true);
    expect(await vistas(job, bomDia)).toContain(HORARIOS);
  });

  it("controle: o turno não viu a 2ª — a guarda não cala, e ela não entra na abertura", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));
    await inbound(HORARIOS, T("23"));
    const job = await turno({ vistoAte: T("05"), envio: { status: "accepted", em: T("37") } });

    expect(await m.regua.ultimaInboundJaRespondida(pool, alvo(crypto.randomUUID()))).toBe(false);
    expect(await vistas(job, bomDia)).toEqual([]);
  });
});

describe("a porta: o handler real de inbound_turn", () => {
  it("a 2ª mensagem, já gravada quando o turno da 1ª lê a conversa, vai para o prompt como mensagem a responder", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));
    await inbound(HORARIOS, T("23"));

    await rodaHandler(bomDia);

    const abertura = prompts.find((p) => p.includes("Novo turno de atendimento"));
    expect(abertura, "o modelo não recebeu a abertura").toBeDefined();
    expect(abertura).toContain("Mensagens atuais do cliente");
    expect(abertura).toContain("Responda a TODAS");
    const bloco = abertura!.slice(abertura!.indexOf("Mensagens atuais do cliente"));
    expect(bloco.indexOf(BOM_DIA)).toBeGreaterThan(-1);
    expect(bloco.indexOf(HORARIOS)).toBeGreaterThan(bloco.indexOf(BOM_DIA));
  });

  it("controle: uma mensagem só, a abertura é a de sempre", async () => {
    const bomDia = await inbound(BOM_DIA, T("05"));

    await rodaHandler(bomDia);

    const abertura = prompts.find((p) => p.includes("Novo turno de atendimento"));
    expect(abertura, "o modelo não recebeu a abertura").toBeDefined();
    expect(abertura).toContain("Mensagem atual do cliente — fonte prioritária");
    expect(abertura).not.toContain("Mensagens atuais do cliente");
  });
});
