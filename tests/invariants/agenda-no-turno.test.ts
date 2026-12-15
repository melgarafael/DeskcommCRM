import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as FollowupTurn from "@/lib/agent-engine/agent/followup-turn";
import type * as CaseReplyTurn from "@/lib/agent-engine/agent/case-reply-turn";
import type * as AgentConfig from "@/lib/agent-engine/agent/agent-config";
import type * as Preview from "@/lib/agent-engine/agent/preview";
import type * as Ponte from "@/lib/agent-engine/edge/crm/mcp-tools";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as Fronteira from "@/lib/atendimento/fronteira-server";
import type { LogFields, Logger } from "@/lib/agent-engine/obs/logger";
import type { ChannelSendResult } from "@/lib/agent-engine/channel-adapter";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * O QUE O TURNO LEMBRA DA AGENDA — o que as ferramentas devolveram neste turno,
 * os compromissos que o contato já tem, e o que disso vale na hora do envio.
 *
 * As travas têm teste próprio (`gate-agenda-stall`, `horario-da-agenda`) e julgam
 * o que recebem. Aqui interessa o que o turno ENTREGA a elas: quando cada fato
 * passa a valer, quem o vê e o que acontece quando a ferramenta e o envio saem
 * juntos. É o que tem de continuar igual quando isso mudar de arquivo (#636,
 * recorte 6).
 *
 * Turno, banco e cadeia de envio são os reais. A ponte das ferramentas é dublê:
 * só assim o teste escolhe o que a agenda devolve e em que instante.
 */

type Ferramenta =
  | "crm_find_free_slots"
  | "crm_book_appointment"
  | "crm_reschedule_appointment"
  | "crm_find_and_book_appointment"
  | "crm_list_event_types";

/** O que cada chamada devolve, na ordem; como função, escolhe também quando. */
let agenda: Array<unknown | (() => Promise<unknown>)> = [];
/** Entradas e saídas das ferramentas de agenda e dos envios, na ordem em que aconteceram. */
let passos: string[] = [];

vi.mock("@/lib/agent-engine/edge/crm/mcp-tools", async (original) => ({
  ...(await original<typeof Ponte>()),
  buildMcpTurnTools: async (
    ...[, , config]: Parameters<typeof Ponte.buildMcpTurnTools>
  ): Promise<Ponte.McpTurnTools> => {
    const { z } = await import("zod");
    const { tool } = await import("@/lib/agent-engine/edge/llm/run-model-call");
    const ferramenta = (nome: string) =>
      tool({
        description: nome,
        inputSchema: z.object({}).passthrough(),
        execute: async () => {
          passos.push(`${nome} começa`);
          const r = agenda.shift();
          try {
            return await (typeof r === "function" ? (r as () => Promise<unknown>)() : r);
          } finally {
            passos.push(`${nome} termina`);
          }
        },
      });
    return {
      tools: Object.fromEntries(config.toolIds.map((id) => [id, ferramenta(id)])) as Ponte.McpTurnTools["tools"],
      toolIds: config.toolIds,
      cobertasPelaNativa: [],
      cleanup: async () => {},
      leiturasRemotas: new Set(),
    };
  },
}));

/** As leituras que o turno faz pelo cliente do Supabase vão ao mesmo banco. */
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => pgComoSupabase(pool) }));

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});

const ORG = "a6e0da00-0636-4000-8000-000000000001";
const CONTACT = "a6e0da00-0636-4000-8000-000000000002";
const OUTRO_CONTATO = "a6e0da00-0636-4000-8000-000000000012";
const SESSION = "a6e0da00-0636-4000-8000-000000000003";
const CONV = "a6e0da00-0636-4000-8000-000000000004";
const AGENT = "a6e0da00-0636-4000-8000-000000000005";
const CASO = "a6e0da00-0636-4000-8000-000000000006";
const WORKER = "agenda-do-turno";

/** Sexta, 14:30 em São Paulo: dentro da janela de resposta e da de disparo. */
const INSTANTE = new Date("2026-09-04T17:30:00Z");
/** A leitura dos compromissos usa o relógio do banco: a agenda do teste fica longe dele. */
const DIA = "08/09/2099";
/** A hora cheia do dia 8 num fuso, como a agenda a devolve. */
const as = (hora: number, desvio = 3): string => new Date(Date.UTC(2099, 8, 8, hora + desvio)).toISOString();
const SAO_PAULO = "America/Sao_Paulo";
const MANAUS = "America/Manaus";
const DE_MANAUS = 4;

type Modules = {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  runAgentPreview: typeof InboundTurn.runAgentPreview;
  createFollowupTurnHandler: typeof FollowupTurn.createFollowupTurnHandler;
  createCaseReplyTurnHandler: typeof CaseReplyTurn.createCaseReplyTurnHandler;
  loadAgentVersionConfig: typeof AgentConfig.loadAgentVersionConfig;
  preview: typeof Preview;
  queue: typeof Queue;
  createFakeRegistry: typeof Providers.createFakeRegistry;
  fronteira: typeof Fronteira;
};
let m: Modules;

const AS_DE_AGENDA: Ferramenta[] = [
  "crm_find_free_slots",
  "crm_book_appointment",
  "crm_reschedule_appointment",
  "crm_find_and_book_appointment",
];

/**
 * Versão publicada é imutável no banco: cada caso publica a sua. Devolve o id dela.
 * Com casos humanos, o agente não tem a passagem: é aí que o sistema abre o caso sozinho.
 */
async function publicar(ferramentas: Ferramenta[], { comCasos = false } = {}): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into ai_agent_versions (organization_id, agent_id, version_number, system_prompt, provider, model,
                                    channel_session_id, status, published_at, tool_ids, handoff_tool_enabled, cases_enabled)
     select $1, $2, coalesce(max(version_number), 0) + 1, 'você é da recepção', 'anthropic', 'claude-da-agenda',
            $3, 'published', now(), $4::text[], not $5, $5
       from ai_agent_versions where agent_id = $2
     returning id`,
    [ORG, AGENT, SESSION, ferramentas, comCasos],
  );
  await pool.query("update ai_agents set published_version_id = $1 where id = $2", [rows[0]!.id, AGENT]);
  return rows[0]!.id;
}

// ── o que a agenda devolve ───────────────────────────────────────────────────

const livres = (horarios: string[], fuso: string | undefined = SAO_PAULO) => ({
  horarios: horarios.map((inicio) => ({ inicio })),
  ...(fuso ? { fuso_da_regra: fuso } : {}),
});
const marcado = (starts_at: string) => ({ marcado: true, compromisso: { id: "c-1", starts_at } });
const recusado = { marcado: false, motivo: "horario_indisponivel", horarios: [] };

// ── o que o modelo escreve ───────────────────────────────────────────────────

const VOU_VER = "Vou verificar os horários disponíveis.";
const ESTA_AGENDADA = "Sua consulta está agendada!";
const oferecer = (...horas: string[]) => `Tenho ${horas.map((h) => `${DIA} às ${h}`).join(" e ")}. Qual prefere?`;

interface Chamada {
  toolName: string;
  input: Record<string, unknown>;
}
const envia = (body: string): Chamada => ({ toolName: "send_message", input: { body } });
const usa = (toolName: Ferramenta): Chamada => ({ toolName, input: { pedido: crypto.randomUUID() } });
const CONSULTA = usa("crm_find_free_slots");
const MARCA = usa("crm_book_appointment");
const PASSA: Chamada = {
  toolName: "request_human_handoff",
  input: { motivo_codigo: "requested_human", por_que: "o cliente pediu uma pessoa" },
};
/** As chamadas de um passo saem juntas; passos diferentes, um depois do outro. */
type Passo = Chamada[];

interface Cenario {
  /** Quando o modelo começa a responder. */
  aoResponder?: () => void;
  /** A leitura dos compromissos espera isto, ou falha com isto. */
  compromissos?: () => Promise<unknown>;
  /** A guarda que cada ferramenta do passo atravessa antes de começar; `n` conta no passo. */
  guarda?: (n: number) => Promise<unknown> | undefined;
  /** A última leitura do envio antes de ele olhar o que o turno sabe da agenda. */
  antesDeOlhar?: () => Promise<unknown>;
  /** Essa leitura voltou: o envio olha em seguida, sem esperar mais nada do banco. */
  aoOlhar?: () => void;
  /** Depois que a trava barrou o texto, antes de o turno saber. */
  aoVetar?: () => Promise<unknown>;
  aoSair?: () => void;
}

const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const FECHAMENTO = JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "resumo" });

/** O que cada envio devolveu ao modelo, na ordem: `saiu` ou o código do veto. */
let envios: string[] = [];
/** O ensino que acompanhou cada veto. */
let ensinos: string[] = [];
let guardasDoPasso = 0;

type Retorno = { toolName: string; output: { value: unknown } };
function anotarEnvios(prompt: Array<{ role: string; content: unknown }>): void {
  const retornos = prompt.filter((x) => x.role === "tool").flatMap((x) => x.content as Retorno[]);
  const meus = retornos
    .filter((r) => r.toolName === "send_message")
    .map((r) => (typeof r.output.value === "string" ? JSON.parse(r.output.value) : r.output.value)) as Array<
    { ok: true } | { ok: false; error: { code: string; message: string } }
  >;
  envios = meus.map((r) => (r.ok ? "saiu" : r.error.code));
  ensinos = meus.flatMap((r) => (r.ok ? [] : [r.error.message]));
}

function modelo(roteiro: Passo[], c: Cenario) {
  const fila = [...roteiro];
  let comecou = false;
  return async (opts: { tools?: unknown[]; prompt: Array<{ role: string; content: unknown }> }) => {
    const responde = (content: unknown[], unified: "stop" | "tool-calls") => ({
      content,
      finishReason: { unified, raw: undefined },
      usage: USO,
      warnings: [],
    });
    if ((opts.tools ?? []).length === 0) return responde([{ type: "text", text: FECHAMENTO }], "stop");
    if (!comecou) c.aoResponder?.();
    comecou = true;
    anotarEnvios(opts.prompt);
    const passo = fila.shift();
    guardasDoPasso = 0;
    if (!passo) return responde([{ type: "text", text: "ok" }], "stop");
    return responde(
      passo.map((x) => ({
        type: "tool-call",
        toolCallId: `c-${crypto.randomUUID()}`,
        toolName: x.toolName,
        input: JSON.stringify(x.input),
      })),
      "tool-calls",
    );
  };
}

// ── rodar ────────────────────────────────────────────────────────────────────

let corpos: string[] = [];
let avisos: Array<{ msg: string; campos: LogFields }> = [];
const logGravador: Logger = {
  info: () => {},
  warn: (msg, campos = {}) => void avisos.push({ msg, campos }),
  error: () => {},
};

function poolGravador(c: Cenario): pg.Pool {
  const query = async (sql: unknown, params?: unknown[]) => {
    const s = typeof sql === "string" ? sql : ((sql as { text?: string }).text ?? "");
    if (/^\s*select starts_at, time_zone from public\.calendar_appointments/.test(s)) await c.compromissos?.();
    if (/fn_autonomous_turn_revoked/.test(s)) await c.guarda?.((guardasDoPasso += 1));
    const ultimaAntesDeOlhar = /select settings -> 'anti_ban' -> \$2 as teto/.test(s);
    if (ultimaAntesDeOlhar) await c.antesDeOlhar?.();
    if (/insert into before_send_traces/.test(s)) await c.aoVetar?.();
    const resposta = await (pool.query as (a: unknown, b?: unknown[]) => Promise<unknown>)(sql, params);
    if (ultimaAntesDeOlhar) c.aoOlhar?.();
    return resposta;
  };
  return new Proxy(pool, {
    get(alvo, chave) {
      if (chave === "query") return query;
      const v = Reflect.get(alvo, chave) as unknown;
      return typeof v === "function" ? v.bind(alvo) : v;
    },
  });
}

function deps(roteiro: Passo[], c: Cenario): InboundTurn.InboundTurnDeps {
  return {
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "fake" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
      queuedRetryDelayMs: 1000,
      respostaObsoletaTetoMs: 120_000,
      breaker: {
        exactFailureWarn: 20,
        exactFailureBlock: 20,
        sameToolFailureWarn: 20,
        sameToolFailureHalt: 20,
        noProgressWarn: 20,
        noProgressBlock: 20,
      },
    },
    log: logGravador,
    registry: m.createFakeRegistry(modelo(roteiro, c) as never),
    channel: () =>
      ({
        channel: "captura",
        send: async (envio: { body: string }): Promise<ChannelSendResult> => {
          passos.push("sai para o cliente");
          corpos.push(envio.body);
          c.aoSair?.();
          return {
            kind: "sent",
            idempotencyKey: `k-${crypto.randomUUID()}`,
            messageId: `m-${crypto.randomUUID()}`,
          } as ChannelSendResult;
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => INSTANTE,
    sleep: async () => {},
    embed: (async () => ({ embedding: Array<number>(1536).fill(0.1), model: "text-embedding-3-small" })) as never,
  };
}

type Kind = "inbound_turn" | "followup_turn" | "case_reply_turn";

async function rodar(kind: Kind, dados: Record<string, unknown>, roteiro: Passo[], c: Cenario): Promise<void> {
  const fronteira = await m.fronteira.readCurrentServiceBoundary(pool, ORG, CONV);
  expect(fronteira, "a conversa do teste não tem fronteira de atendimento").not.toBeNull();
  const payload = { ...dados, service_boundary: fronteira };
  // O turno anterior do caso deixa o job dele aberto, e a fila só entrega um por contato.
  await pool.query("update job_queue set status = 'done', locked_by = null, locked_at = null where organization_id = $1", [ORG]);
  const { job } = await m.queue.enqueueJob(pool, ORG, { kind, leadId: CONTACT, payload, maxAttempts: 3 });
  const [claimed] = await m.queue.claimJobs(pool, { workerId: WORKER, maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  const handler = {
    inbound_turn: m.createInboundTurnHandler,
    followup_turn: m.createFollowupTurnHandler,
    case_reply_turn: m.createCaseReplyTurnHandler,
  }[kind](deps(roteiro, c));
  // Como o worker: é o que põe a guarda de atendimento na frente de cada ferramenta.
  const db = poolGravador(c);
  guardasDoPasso = 0;
  await m.fronteira.withServiceJob(db, claimed!, () => handler(claimed!, db, { workerId: WORKER }));
}

async function mensagem(corpo: string): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered',$6,'external_device', now())`,
    [id, ORG, CONV, SESSION, CONTACT, corpo],
  );
  return id;
}

/** O cliente escreveu, e o modelo segue o roteiro. */
async function responder(roteiro: Passo[], c: Cenario = {}): Promise<void> {
  await rodar(
    "inbound_turn",
    {
      conversation_id: CONV,
      contact_id: CONTACT,
      channel_session_id: SESSION,
      inbound_message_id: await mensagem("Queria uma consulta"),
      crm_event_id: crypto.randomUUID(),
    },
    roteiro,
    c,
  );
}

async function retomar(roteiro: Passo[]): Promise<void> {
  await mensagem("Vou pensar e te falo");
  await rodar("followup_turn", { reason: "o cliente parou de responder" }, roteiro, {});
}

async function retornarCaso(roteiro: Passo[]): Promise<void> {
  await mensagem("Vocês atendem na terça?");
  await pool.query(
    `insert into agent_cases (id, organization_id, conversation_id, title, summary, blocker, status, closed_at)
     values ($1,$2,$3,'Terça','cliente quer terça','fora da grade','resolved',now())`,
    [CASO, ORG, CONV],
  );
  await rodar("case_reply_turn", { case_id: CASO, action: "resolved", body: "Atendemos na terça sim." }, roteiro, {});
}

async function compromisso(
  inicio: string | Date,
  { fuso = SAO_PAULO, status = "confirmed", contato = CONTACT } = {},
): Promise<void> {
  await pool.query(
    `insert into calendar_appointments (organization_id, contact_id, title, starts_at, ends_at, time_zone, status, cancelled_at)
     values ($1,$2,'Consulta',$3::timestamptz,$3::timestamptz + interval '1 hour',$4,$5,
             case when $5 = 'cancelled' then now() end)`,
    [ORG, contato, inicio, fuso, status],
  );
}

/** Uma porta que um lado abre e o outro espera. */
function porta() {
  let abrir!: () => void;
  const aberta = new Promise<void>((r) => {
    abrir = r;
  });
  return { abrir, aberta };
}
/** Tempo para quem foi liberado agora terminar o que estava fazendo. */
const respiro = () => new Promise<void>((r) => setTimeout(r, 50));

const SEM_FERRAMENTA = "agenda_stall_sem_ferramenta";
const SEM_FONTE = "horario_sem_fonte";
const SEM_MARCAR = "agenda_confirmou_sem_marcar";

// ── semente ──────────────────────────────────────────────────────────────────

beforeAll(async () => {
  const turno = await import("@/lib/agent-engine/agent/inbound-turn");
  m = {
    createInboundTurnHandler: turno.createInboundTurnHandler,
    runAgentPreview: turno.runAgentPreview,
    createFollowupTurnHandler: (await import("@/lib/agent-engine/agent/followup-turn")).createFollowupTurnHandler,
    createCaseReplyTurnHandler: (await import("@/lib/agent-engine/agent/case-reply-turn")).createCaseReplyTurnHandler,
    loadAgentVersionConfig: (await import("@/lib/agent-engine/agent/agent-config")).loadAgentVersionConfig,
    preview: await import("@/lib/agent-engine/agent/preview"),
    queue: await import("@/lib/agent-engine/queue/queue"),
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
    fronteira: await import("@/lib/atendimento/fronteira-server"),
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'agenda-do-turno','Agenda do Turno','Agenda do Turno') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'agenda-do-turno','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt, kind)
     values ($1,$2,'Agente da agenda','você é da recepção','mcp_agent') on conflict (id) do nothing`,
    [AGENT, ORG],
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
  agenda = [];
  passos = [];
  envios = [];
  ensinos = [];
  corpos = [];
  avisos = [];
  for (const t of [
    "calendar_appointments",
    "agent_case_events",
    "passagens_de_atendimento",
    "agent_cases",
    "agent_inbox_items",
    "agent_turn_traces",
    "lead_checkpoints",
    "lead_state",
    "outbound_copies",
    "pacing_ledger",
    "send_ledger",
    "llm_calls",
    "messages",
    "cron_jobs",
    "job_queue",
    "event_log",
    "conversations",
    "contacts",
  ]) {
    await pool.query(`delete from ${t} where organization_id = $1`, [ORG]);
  }
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1,$3,'Cliente da agenda','+5511900006366'), ($2,$3,'Outro cliente','+5511900006367')`,
    [CONTACT, OUTRO_CONTATO, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [CONV, ORG, CONTACT, SESSION],
  );
  await publicar(AS_DE_AGENDA);
});

afterAll(async () => {
  await pool.end();
});

describe("a ferramenta rodou?", () => {
  it("sem chamar nenhuma, a promessa de olhar a agenda não sai", async () => {
    await responder([[envia(VOU_VER)]]);
    expect(envios).toEqual([SEM_FERRAMENTA]);
    expect(corpos).toEqual([]);
  });

  it.each(AS_DE_AGENDA)("%s libera a promessa para o resto do turno", async (ferramenta) => {
    agenda = [recusado];
    await responder([[usa(ferramenta)], [envia(VOU_VER)]]);
    expect(corpos).toEqual([VOU_VER]);
  });

  it("a que falhou também conta como chamada", async () => {
    agenda = [() => Promise.reject(new Error("agenda fora do ar"))];
    await responder([[CONSULTA], [envia(VOU_VER)]]);
    expect(corpos).toEqual([VOU_VER]);
  });

  it("listar os tipos de atendimento não conta", async () => {
    await publicar([...AS_DE_AGENDA, "crm_list_event_types"]);
    agenda = [{ tipos: [{ slug: "consulta" }] }];
    await responder([[usa("crm_list_event_types")], [envia(VOU_VER)]]);
    expect(envios).toEqual([SEM_FERRAMENTA]);
  });

  it("vale para um turno só: o seguinte começa do zero", async () => {
    agenda = [livres([as(9)])];
    await responder([[CONSULTA], [envia(oferecer("9h"))]]);
    expect(envios).toEqual(["saiu"]);
    await responder([[envia(VOU_VER), envia(oferecer("9h"))]]);
    expect(envios).toEqual([SEM_FERRAMENTA, SEM_FONTE]);
  });
});

describe("o que a ferramenta devolveu", () => {
  it("só o horário que ela devolveu pode ser oferecido", async () => {
    agenda = [livres([as(9)])];
    await responder([[CONSULTA], [envia(oferecer("10h"))], [envia(oferecer("9h"))]]);
    expect(envios).toEqual([SEM_FONTE, "saiu"]);
    expect(corpos).toEqual([oferecer("9h")]);
  });

  it("as consultas do turno se somam", async () => {
    agenda = [livres([as(9)]), livres([as(15)])];
    await responder([[CONSULTA], [usa("crm_find_free_slots")], [envia(oferecer("9h", "15h"))]]);
    expect(corpos).toEqual([oferecer("9h", "15h")]);
  });

  it("sem marcação gravada, não diz que está agendada", async () => {
    agenda = [recusado];
    await responder([[MARCA], [envia(ESTA_AGENDADA)]]);
    expect(envios).toEqual([SEM_MARCAR]);
  });

  it("marcou: confirma, cita o horário marcado e ainda oferece outro, mesmo com a consulta vindo depois", async () => {
    agenda = [marcado(as(16)), livres([as(9)])];
    const confirma = `Sua consulta está agendada: ${DIA} às 16h. Se preferir trocar, tenho ${DIA} às 9h.`;
    await responder([[MARCA], [CONSULTA], [envia(confirma)]]);
    expect(corpos).toEqual([confirma]);
  });
});

describe("o fuso em que o texto é lido", () => {
  it("é o da agenda que a ferramenta consultou", async () => {
    agenda = [livres([as(9, DE_MANAUS)], MANAUS)];
    await responder([[CONSULTA], [envia(oferecer("10h"))], [envia(oferecer("9h"))]]);
    expect(envios).toEqual([SEM_FONTE, "saiu"]);
  });

  it("sem fuso nenhum, é o de São Paulo", async () => {
    agenda = [livres([as(9)], "")];
    await responder([[CONSULTA], [envia(oferecer("9h"))]]);
    expect(envios).toEqual(["saiu"]);
  });

  it("o da última consulta vale para o turno todo", async () => {
    agenda = [livres([as(10)], MANAUS), livres([as(15)])];
    await responder([[CONSULTA], [usa("crm_find_free_slots")], [envia(oferecer("10h", "15h"))]]);
    expect(envios).toEqual(["saiu"]);
  });

  it("sem consulta, é o do compromisso do contato; a consulta que não diz o fuso não o apaga", async () => {
    await compromisso(as(9, DE_MANAUS), { fuso: MANAUS });
    agenda = [livres([as(14, DE_MANAUS)], "")];
    await responder([[envia(oferecer("9h"))], [CONSULTA], [envia(`Ou ${DIA} às 14h, se preferir a tarde.`)]]);
    expect(envios).toEqual(["saiu", "saiu"]);
  });

  it.each(["antes", "depois"])("o da ferramenta vence o do compromisso lido %s dela", async (quando) => {
    await compromisso(as(16, DE_MANAUS), { fuso: MANAUS });
    const lido = porta();
    const consultou = porta();
    agenda = [
      async () => {
        if (quando === "antes") await lido.aberta;
        return livres([as(9)]);
      },
    ];
    await responder([[CONSULTA], [envia(oferecer("9h"))]], {
      compromissos: async () => {
        if (quando === "antes") void respiro().then(lido.abrir);
        else await consultou.aberta.then(respiro);
      },
      aoResponder: () => void respiro().then(consultou.abrir),
    });
    expect(envios).toEqual(["saiu"]);
  });
});

describe("os compromissos que o contato já tem", () => {
  it("lembrar o que é dele não exige consultar a agenda; o resto exige", async () => {
    await compromisso(as(9));
    await responder([[envia(oferecer("10h"))], [envia(`Sua consulta está agendada: ${DIA} às 9h.`)]]);
    expect(envios).toEqual([SEM_FONTE, "saiu"]);
  });

  it.each([
    ["cancelado", { status: "cancelled" }],
    ["de outro contato", { contato: OUTRO_CONTATO }],
  ])("compromisso %s não é dele", async (_nome, outro) => {
    await compromisso(as(9), outro);
    await responder([[envia(oferecer("9h"))]]);
    expect(envios).toEqual([SEM_FONTE]);
  });

  it.each([
    ["nas últimas 24 horas", 20, "saiu"],
    ["antes disso", 28, SEM_FONTE],
  ])("compromisso que começou %s", async (_nome, horasAtras, esperado) => {
    const inicio = new Date(Math.floor(Date.now() / 3_600_000 - horasAtras) * 3_600_000);
    await compromisso(inicio);
    const [data, hora] = inicio.toLocaleString("pt-BR", { timeZone: SAO_PAULO }).split(", ");
    await responder([[envia(`Você veio em ${data} às ${Number(hora!.slice(0, 2))}h, certo?`)]]);
    expect(envios).toEqual([esperado]);
  });

  it("o envio espera a leitura que ainda não voltou", async () => {
    await compromisso(as(9));
    const demora = porta();
    await responder([[envia(oferecer("9h"))]], {
      compromissos: () => demora.aberta,
      aoResponder: () => void setTimeout(demora.abrir, 500),
    });
    expect(envios).toEqual(["saiu"]);
  });

  it("contato sem compromisso nenhum: a leitura deu certo, e o log não diz o contrário", async () => {
    await responder([[envia("Qual dia fica melhor?")]]);
    expect(envios).toEqual(["saiu"]);
    expect(avisos.filter((a) => a.msg.startsWith("compromissos do contato não lidos"))).toEqual([]);
  });

  it("leitura que falha: o turno atende, e o horário dele passa a exigir a agenda", async () => {
    await compromisso(as(9));
    await responder([[envia(oferecer("9h"))], [envia("Qual dia fica melhor?")]], {
      compromissos: () => Promise.reject(new Error("banco fora do ar")),
    });
    expect(envios).toEqual([SEM_FONTE, "saiu"]);
    expect(avisos).toContainEqual({
      msg: "compromissos do contato não lidos (gate de horário fica mais rígido)",
      campos: expect.objectContaining({ error: "banco fora do ar" }),
    });
  });
});

describe("ferramenta e envio no mesmo passo", () => {
  /** A ferramenta, chamada antes do envio, só termina depois que ele foi decidido. */
  async function juntos(ferramenta: Chamada, devolve: unknown, corpo: string): Promise<void> {
    const decidido = porta();
    agenda = [() => decidido.aberta.then(() => devolve)];
    await responder([[ferramenta, envia(corpo)], [envia(`${corpo} Pode ser?`)]], {
      aoVetar: async () => decidido.abrir(),
      aoSair: decidido.abrir,
    });
  }

  it("a promessa sai com a consulta ainda rodando", async () => {
    await juntos(CONSULTA, livres([as(9)]), VOU_VER);
    expect(envios[0]).toBe("saiu");
    expect(passos.slice(0, 3)).toEqual([
      "crm_find_free_slots começa",
      "sai para o cliente",
      "crm_find_free_slots termina",
    ]);
  });

  // Com o envio escrito primeiro, a consulta só começa depois de atravessar a própria guarda.
  it.each([
    ["começou antes de o envio olhar: a promessa sai", true, "saiu"],
    ["começou depois: a promessa é barrada", false, SEM_FERRAMENTA],
  ])("o envio escrito antes da consulta, e ela %s", async (_nome, consultaChegaAntes, esperado) => {
    const comecou = porta();
    const vetou = porta();
    agenda = [
      async () => {
        comecou.abrir();
        return livres([as(9)]);
      },
    ];
    await responder([[envia(VOU_VER), CONSULTA]], {
      antesDeOlhar: async () => (consultaChegaAntes ? comecou.aberta : undefined),
      guarda: (n) => (n === 2 && !consultaChegaAntes ? vetou.aberta : undefined),
      aoVetar: async () => vetou.abrir(),
    });
    expect(envios).toEqual([esperado]);
    expect(passos[0]).toBe("crm_find_free_slots começa");
  });

  it("o horário que a consulta ainda não devolveu é barrado, e sai no passo seguinte", async () => {
    await juntos(CONSULTA, livres([as(9)]), oferecer("9h"));
    expect(envios).toEqual([SEM_FONTE, "saiu"]);
  });

  it("a marcação que ainda não voltou não confirma, e confirma no passo seguinte", async () => {
    await juntos(MARCA, marcado(as(9)), ESTA_AGENDADA);
    expect(envios).toEqual([SEM_MARCAR, "saiu"]);
  });

  it("a consulta que volta enquanto o envio se prepara já conta", async () => {
    const preparando = porta();
    agenda = [() => preparando.aberta.then(() => livres([as(9)]))];
    await responder([[CONSULTA, envia(oferecer("9h"))]], {
      antesDeOlhar: async () => {
        preparando.abrir();
        await respiro();
      },
    });
    expect(envios).toEqual(["saiu"]);
  });

  it.each([
    ["o horário já vale", oferecer("9h"), "saiu"],
    ["a promessa ainda não", VOU_VER, SEM_FERRAMENTA],
  ])("a consulta que roda enquanto o envio espera os compromissos: %s", async (_nome, corpo, esperado) => {
    const olhou = porta();
    const consultou = porta();
    agenda = [
      async () => {
        void respiro().then(consultou.abrir);
        return livres([as(9)]);
      },
    ];
    await responder([[envia(corpo), CONSULTA]], {
      compromissos: () => consultou.aberta,
      aoOlhar: olhou.abrir,
      guarda: (n) => (n === 2 ? olhou.aberta : undefined),
    });
    expect(envios).toEqual([esperado]);
  });

  it("duas ferramentas juntas: vale o que as duas devolveram", async () => {
    agenda = [livres([as(9)]), marcado(as(16))];
    await responder([[CONSULTA, MARCA], [envia(`Está agendado: ${DIA} às 16h. Antes, só ${DIA} às 9h.`)]]);
    expect(envios).toEqual(["saiu"]);
  });
});

const mandaPassar = (ensino: string) => ensino.includes("Vou pedir para a equipe finalizar");
const PROMETE_PASSAR = `Vou encaminhar o seu pedido para a nossa equipe agora. O horário é ${DIA} às 9h.`;

// O segundo veto de vocabulário interno solta o texto, e o segundo de promessa sem caso abre o
// caso: nos dois, a cadeia roda de novo sem aquela trava, e as outras continuam valendo.
describe.each([
  [
    "vocabulário interno",
    "internal_vocabulary_leak",
    "Estou olhando crm_find_free_slots aqui.",
    `Segundo crm_find_free_slots, tenho ${DIA} às 9h.`,
    false,
  ],
  [
    "promessa de pessoa sem caso",
    "case_promise_without_case",
    "Vou encaminhar o seu pedido para a nossa equipe agora.",
    PROMETE_PASSAR,
    true,
  ],
])("a segunda passagem do mesmo envio pela cadeia: %s", (_nome, codigo, primeiro, comHorario, comCasos) => {
  beforeEach(async () => {
    await publicar(AS_DE_AGENDA, { comCasos });
  });

  it("julga com o que o turno sabia na primeira: a consulta que voltou no meio não conta", async () => {
    const barrado = porta();
    let vetos = 0;
    let passosNoVeto: string[] = [];
    agenda = [() => barrado.aberta.then(() => livres([as(9)]))];
    await responder([[envia(primeiro)], [CONSULTA, envia(comHorario)], [envia(oferecer("9h"))]], {
      aoVetar: async () => {
        vetos += 1;
        if (vetos !== 2) return;
        barrado.abrir();
        await respiro();
        passosNoVeto = [...passos];
      },
    });
    expect(passosNoVeto).toEqual(["crm_find_free_slots começa", "crm_find_free_slots termina"]);
    expect(envios).toEqual([codigo, SEM_FONTE, "saiu"]);
  });

  it("a consulta que voltou antes do envio conta nas duas", async () => {
    agenda = [livres([as(9)])];
    await responder([[CONSULTA], [envia(primeiro)], [envia(comHorario)]]);
    expect(envios).toEqual([codigo, "saiu"]);
  });

  it("o veto de horário nessa passagem não entra na conta da insistência", async () => {
    await responder([
      [envia(primeiro)],
      [envia(comHorario)],
      [envia(oferecer("10h"))],
      [envia(oferecer("11h"))],
      [envia(oferecer("14h"))],
    ]);
    expect(envios).toEqual([codigo, SEM_FONTE, SEM_FONTE, SEM_FONTE, SEM_FONTE]);
    expect(ensinos.map(mandaPassar)).toEqual([false, false, false, false, true]);
  });
});

describe("a insistência no horário sem fonte", () => {
  it("os dois vetos de horário contam juntos: no terceiro, o ensino manda passar para a equipe", async () => {
    await responder([[envia(ESTA_AGENDADA)], [envia(oferecer("9h"))], [envia(oferecer("10h"))]]);
    expect(envios).toEqual([SEM_MARCAR, SEM_FONTE, SEM_FONTE]);
    expect(ensinos.map(mandaPassar)).toEqual([false, false, true]);
  });

  it("outros vetos não contam", async () => {
    await responder([[envia(VOU_VER)], [envia(oferecer("9h"))], [envia(oferecer("10h"))], [envia(oferecer("11h"))]]);
    expect(envios).toEqual([SEM_FERRAMENTA, SEM_FONTE, SEM_FONTE, SEM_FONTE]);
    expect(ensinos.map(mandaPassar)).toEqual([false, false, false, true]);
  });

  it("a mensagem que saiu no meio não zera a conta", async () => {
    await responder([
      [envia(oferecer("9h"))],
      [envia("Qual dia fica melhor?")],
      [envia(oferecer("10h"))],
      [envia(oferecer("11h"))],
    ]);
    expect(envios).toEqual([SEM_FONTE, "saiu", SEM_FONTE, SEM_FONTE]);
    expect(ensinos.map(mandaPassar)).toEqual([false, false, true]);
  });

  it("os envios do mesmo passo são contados um a um", async () => {
    await responder([[envia(oferecer("9h")), envia(oferecer("10h")), envia(oferecer("11h"))]]);
    expect(ensinos.map(mandaPassar)).toEqual([false, false, true]);
  });
});

describe("a fala que sai junto da passagem", () => {
  it("é julgada com a agenda do instante da passagem, não com a do envio barrado", async () => {
    agenda = [livres([as(9)])];
    await responder([[envia(PROMETE_PASSAR)], [CONSULTA], [PASSA]]);
    expect(corpos).toEqual([PROMETE_PASSAR]);
  });

  it("com horário sem fonte, o cliente recebe o aviso do sistema no lugar dela", async () => {
    await responder([[envia(PROMETE_PASSAR)], [PASSA]]);
    expect(corpos).toHaveLength(1);
    expect(corpos[0]).not.toContain("9h");
  });
});

describe("em todo turno que fala com o cliente", () => {
  it.each([
    ["mensagem", responder],
    ["follow-up", retomar],
    ["retorno de caso", retornarCaso],
  ] as const)("%s: a agenda do turno vale igual", async (_nome, turno) => {
    agenda = [livres([as(9)])];
    await turno([[envia(oferecer("9h"))], [CONSULTA], [envia(oferecer("9h"))]]);
    expect(envios).toEqual([SEM_FONTE, "saiu"]);
  });

  it("agente sem ferramenta de agenda: nada disso é cobrado", async () => {
    await publicar(["crm_list_event_types"]);
    await responder([[envia(VOU_VER)], [envia(oferecer("9h"))], [envia(ESTA_AGENDADA)]]);
    expect(envios).toEqual(["saiu", "saiu", "saiu"]);
  });
});

describe("na prévia", () => {
  async function prever(roteiro: Passo[], comContato = false, c: Cenario = {}): Promise<Preview.PreviewResult> {
    const versao = await publicar(AS_DE_AGENDA);
    const context = m.preview.scenarioContext([
      { direction: "inbound", body: "Queria uma consulta", sent_at: INSTANTE.toISOString() },
    ]);
    const result = m.preview.newPreviewResult();
    await m.runAgentPreview(deps(roteiro, c), poolGravador(c), {
      kind: comContato ? "assisted" : "sandbox",
      organizationId: ORG,
      runId: crypto.randomUUID(),
      agent: (await m.loadAgentVersionConfig(pool, ORG, AGENT, versao))!,
      context,
      contactId: comContato ? CONTACT : null,
      channelId: SESSION,
      result,
    });
    return result;
  }
  const propostos = (r: Preview.PreviewResult) => r.candidates.map((x) => x.body);

  it("a consulta roda e vale como no turno real", async () => {
    agenda = [livres([as(9)])];
    const r = await prever([[envia(VOU_VER)], [envia(oferecer("9h"))], [CONSULTA], [envia(VOU_VER)], [envia(oferecer("9h"))]]);
    expect(r.impediments.map((x) => x.code)).toEqual([SEM_FERRAMENTA, SEM_FONTE]);
    expect(propostos(r)).toEqual([VOU_VER, oferecer("9h")]);
  });

  it("a marcação é só proposta: não roda, não conta como chamada e não confirma", async () => {
    agenda = [marcado(as(9))];
    const r = await prever([[MARCA], [envia(VOU_VER)], [envia(ESTA_AGENDADA)]]);
    expect(passos).toEqual([]);
    expect(r.proposals.map((x) => x.tool)).toEqual(["crm_book_appointment"]);
    expect(r.impediments.map((x) => x.code)).toEqual([SEM_FERRAMENTA, SEM_MARCAR]);
  });

  it("a insistência não é contada: o ensino não muda", async () => {
    const r = await prever([[envia(oferecer("9h"))], [envia(oferecer("10h"))], [envia(oferecer("11h"))]]);
    expect(r.impediments.map((x) => x.code)).toEqual([SEM_FONTE, SEM_FONTE, SEM_FONTE]);
    expect(r.impediments.map((x) => mandaPassar(x.message))).toEqual([false, false, false]);
  });

  it("com contato, o compromisso dele é conhecido desde o primeiro texto, mesmo com a leitura lenta", async () => {
    await compromisso(as(9));
    const r = await prever([[envia(oferecer("9h"))]], true, { compromissos: () => respiro().then(respiro) });
    expect(propostos(r)).toEqual([oferecer("9h")]);
  });
});
