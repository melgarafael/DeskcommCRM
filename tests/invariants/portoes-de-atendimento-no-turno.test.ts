import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as FollowupTurn from "@/lib/agent-engine/agent/followup-turn";
import type * as CaseReplyTurn from "@/lib/agent-engine/agent/case-reply-turn";
import type * as AvisoForaDoHorario from "@/lib/agent-engine/agent/aviso-fora-do-horario";
import type * as AgentConfig from "@/lib/agent-engine/agent/agent-config";
import type * as Preview from "@/lib/agent-engine/agent/preview";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as Fronteira from "@/lib/atendimento/fronteira-server";
import type { LogFields, Logger } from "@/lib/agent-engine/obs/logger";
import type { ChannelSendResult } from "@/lib/agent-engine/channel-adapter";

/**
 * O AGENTE ATENDE ESTA MENSAGEM, AGORA? — o que o turno pergunta antes de chamar
 * o modelo. Primeiro as duas detecções sobre o que o cliente escreveu: "quero uma
 * pessoa" (F4-06, #3106) e "quero parar" (F4-07). Depois as quatro réguas: o
 * público do agente (#3722), o filtro de palavra-chave (#2679, #3142), o horário
 * de funcionamento (#1926, #3877) e o intervalo mínimo entre respostas (#3940).
 *
 * Roda os três handlers reais (mensagem, follow-up e retorno de caso) contra o
 * banco real e descreve o que fica: se o modelo foi chamado, o que saiu para o
 * cliente, o que aconteceu com o job, o que foi lido e em que ORDEM. É o que tem
 * de continuar igual quando o trecho mudar de arquivo (#636, recorte 5).
 *
 * O texto do aviso de fora do horário tem teste próprio
 * (`aviso-fora-do-horario.test.ts`); aqui interessa QUANDO o turno o pede.
 */

/** O que o turno fez, na ordem: leituras das réguas, pedido do aviso, reagendamento, passagem. */
let passos: string[] = [];
let pedidosDeAviso: AvisoForaDoHorario.EntradaDoAviso[] = [];
let desfechoDoAviso: AvisoForaDoHorario.DecisaoDoAviso | Error;
const JA_AVISADO = { enviar: false, motivo: "ja_avisado" } as AvisoForaDoHorario.DecisaoDoAviso;
vi.mock("@/lib/agent-engine/agent/aviso-fora-do-horario", async (original) => ({
  ...(await original<typeof AvisoForaDoHorario>()),
  enviaAvisoForaDoHorario: async (_portas: unknown, entrada: AvisoForaDoHorario.EntradaDoAviso) => {
    passos.push("aviso do horário");
    pedidosDeAviso.push(entrada);
    if (desfechoDoAviso instanceof Error) throw desfechoDoAviso;
    return desfechoDoAviso;
  },
}));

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
  max: 3,
});

const ORG = "a7e0de00-0636-4000-8000-000000000001";
const CONTACT = "a7e0de00-0636-4000-8000-000000000002";
const SESSION = "a7e0de00-0636-4000-8000-000000000003";
const CONV = "a7e0de00-0636-4000-8000-000000000004";
const AGENT = "a7e0de00-0636-4000-8000-000000000005";
const CASO = "a7e0de00-0636-4000-8000-000000000006";
const WORKER = "portoes-do-turno";

/** Sexta, 14:30 em São Paulo: dentro da janela anti-ban de resposta e de disparo. */
const SEXTA = new Date("2026-09-04T17:30:00Z");
/** Segunda, 7 de setembro, 10:00 em São Paulo: feriado nacional em dia de semana. */
const FERIADO = new Date("2026-09-07T13:00:00Z");
const HORA = 3_600_000;
const DEZ_MIN = 600_000;

type Modules = {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  runAgentPreview: typeof InboundTurn.runAgentPreview;
  loadAgentVersionConfig: typeof AgentConfig.loadAgentVersionConfig;
  preview: typeof Preview;
  JobSettledError: typeof InboundTurn.JobSettledError;
  createFollowupTurnHandler: typeof FollowupTurn.createFollowupTurnHandler;
  createCaseReplyTurnHandler: typeof CaseReplyTurn.createCaseReplyTurnHandler;
  queue: typeof Queue;
  createFakeRegistry: typeof Providers.createFakeRegistry;
  readCurrentServiceBoundary: typeof Fronteira.readCurrentServiceBoundary;
};
let m: Modules;

// ── a versão publicada do agente, caso a caso ────────────────────────────────

/** Atende de segunda a sexta, das 8h às 12h: às 14:30 de sexta está fechado. */
const SO_DE_MANHA = { timezone: "America/Sao_Paulo", start: "08:00", end: "12:00", weekdays: [1, 2, 3, 4, 5] };
/** Da sexta às 14:30 até a segunda às 8h. */
const ATE_SEGUNDA_MS = 65.5 * HORA;
const SO_ORCAMENTO = "orçamento";
/** O contato deste arquivo tem a etiqueta `cliente`. */
const SEM_CLIENTES = ["cliente"];

interface Agente {
  filtros?: {
    keyword_regex?: string;
    exclude_tags?: string[];
    business_hours?: typeof SO_DE_MANHA & {
      notice?: string;
      notice_feriado?: string;
      fechado_em_feriado_nacional?: boolean;
    };
  };
  intervaloMs?: number;
  /** Palavras de passagem da tela. Ausente: as do banco, que incluem "atendente". */
  palavrasDePassagem?: string[];
}

/** Versão publicada é imutável no banco: cada caso publica a sua. Devolve o id dela. */
async function publicar(a: Agente): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into ai_agent_versions (organization_id, agent_id, version_number, system_prompt, provider, model,
                                    channel_session_id, status, published_at, trigger_config, reply_min_interval_ms,
                                    handoff_keywords)
     select $1, $2, coalesce(max(version_number), 0) + 1, 'você é um vendedor', 'anthropic', 'claude-dos-portoes',
            $3, 'published', now(), $4::jsonb, $5,
            coalesce($6::text[], array['falar com humano', 'atendente', 'pessoa real'])
       from ai_agent_versions where agent_id = $2
     returning id`,
    [ORG, AGENT, SESSION, JSON.stringify({ filters: a.filtros ?? {} }), a.intervaloMs ?? null, a.palavrasDePassagem ?? null],
  );
  await pool.query("update ai_agents set published_version_id = $1 where id = $2", [rows[0]!.id, AGENT]);
  return rows[0]!.id;
}

// ── modelo, canal e pool ─────────────────────────────────────────────────────

const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const FECHAMENTO = JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "resumo" });
/** Vezes que o modelo que atende (o que recebe ferramentas) foi chamado. */
let atendimentos = 0;
let corpos: string[] = [];

const modelo = async (opts: { tools?: unknown[] }) => {
  const responde = (content: unknown[], unified: "stop" | "tool-calls") => ({
    content,
    finishReason: { unified, raw: undefined },
    usage: USO,
    warnings: [],
  });
  if ((opts.tools ?? []).length === 0) return responde([{ type: "text", text: FECHAMENTO }], "stop");
  atendimentos += 1;
  if (atendimentos > 1) return responde([{ type: "text", text: "ok" }], "stop");
  // Corpo único: o anti-repetição veta a mesma cópia entre turnos.
  const body = `Tudo certo por aqui (${crypto.randomUUID().slice(0, 8)}).`;
  return responde(
    [{ type: "tool-call", toolCallId: "c-1", toolName: "send_message", input: JSON.stringify({ body }) }],
    "tool-calls",
  );
};

/** As leituras e escritas que identificam cada régua. */
const MARCOS: ReadonlyArray<readonly [string, RegExp]> = [
  ["lê se já respondeu", /metadata->>'ai_actor_id' = \$3/],
  ["lê o país", /select country from organizations/],
  ["lê a última resposta", /^\s*select max\(created_at\) as em from messages/],
  ["reagenda", /update job_queue\s+set status = 'pending'/],
  ["passa para a equipe", /update contacts set force_human = true/],
];

/**
 * As consultas dos três primeiros portões (pessoa, lista e janela). Diferente
 * dos MARCOS, não entram em `passos`: servem para disparar algo, falhar ou
 * devolver vazio numa delas. O número diz QUAL ocorrência (a do handler vem
 * antes da do turno, e o envio relê a pausa depois).
 */
/** A mensagem de toda falha injetada: longa, para os logs mostrarem onde cortam. */
const FALHA_INJETADA = `falha injetada ${"x".repeat(300)}`;

const GANCHOS: ReadonlyArray<readonly [string, RegExp]> = [
  ["lê a pausa", /as handoff\s+from contacts c/],
  ["marca a pendência", /jsonb_build_object\('inbound_message_id'/],
  ["lê a lista", /cs\.metadata\s+as channel_metadata/],
  ["renova a autorização", /set ai_authorized_at = now\(\)/],
  ["lê a janela", /left join channel_knobs k/],
  ["abre o aviso da janela", /select \$1, 'other', 'warn', \$2, \$3, \$4, \$5/],
  ["resolve o aviso da janela", /set status = 'resolved', resolved_at = now\(\)\s+where organization_id = \$1 and ref_kind = \$2 and ref_id = \$3/],
];
type Gancho = readonly [string, number];

interface Cenario {
  agora?: Date;
  /** A consulta deste marco (ou desta ocorrência de um gancho) lança. */
  falhar?: string | Gancho;
  /** Roda quando o turno chega neste marco (ou nesta ocorrência de um gancho), antes da consulta. */
  quando?: readonly [string, () => Promise<unknown>] | readonly [string, () => Promise<unknown>, number];
  /** Esta ocorrência de um gancho devolve zero linhas, sem ir ao banco. */
  vazio?: Gancho;
  /** Roda quando o turno vai escrever o aviso da passagem, antes de a cadeia de envio conferir as travas. */
  antesDoAviso?: () => Promise<unknown>;
  /** O canal recusa o envio. */
  canalFora?: boolean;
}

/** A consulta com que o aviso da passagem começa: o idioma em que ele será escrito. */
const COMECO_DO_AVISO = /^select locale from organizations where id = \$1$/;

function poolGravador(c: Cenario): pg.Pool {
  const vistos = new Map<string, number>();
  const query = async (sql: unknown, params?: unknown[]) => {
    const s = typeof sql === "string" ? sql : ((sql as { text?: string }).text ?? "");
    if (c.antesDoAviso && COMECO_DO_AVISO.test(s)) await c.antesDoAviso();
    const gancho = GANCHOS.find(([, re]) => re.test(s))?.[0];
    if (gancho !== undefined) {
      const n = (vistos.get(gancho) ?? 0) + 1;
      vistos.set(gancho, n);
      const eh = (g: Gancho | undefined) => g !== undefined && g[0] === gancho && g[1] === n;
      if (c.quando !== undefined && c.quando[0] === gancho && (c.quando[2] ?? 1) === n) await c.quando[1]();
      if (typeof c.falhar !== "string" && eh(c.falhar)) throw new Error(FALHA_INJETADA);
      if (eh(c.vazio)) return { rows: [], rowCount: 0 };
    }
    const marco = MARCOS.find(([, re]) => re.test(s))?.[0];
    if (marco !== undefined) {
      passos.push(marco);
      if (c.quando?.[0] === marco) await c.quando[1]();
      if (c.falhar === marco) throw new Error(FALHA_INJETADA);
    }
    return (pool.query as (a: unknown, b?: unknown[]) => Promise<unknown>)(sql, params);
  };
  return new Proxy(pool, {
    get(alvo, chave) {
      if (chave === "query") return query;
      const v = Reflect.get(alvo, chave) as unknown;
      return typeof v === "function" ? v.bind(alvo) : v;
    },
  });
}

let registros: Array<{ nivel: string; msg: string; campos: LogFields }> = [];
const anotar =
  (nivel: string) =>
  (msg: string, campos: LogFields = {}) => {
    registros.push({ nivel, msg, campos });
  };
const logGravador: Logger = { info: anotar("info"), warn: anotar("warn"), error: anotar("error") };
/** Quem atende também lê o país, depois das réguas, para dizer ao modelo se hoje é feriado. */
const passosSemPais = () => passos.filter((p) => p !== "lê o país");
/** As linhas com que uma régua explica por que o turno parou. */
const paradas = () => registros.filter((r) => /^turno (pulado|adiado)/.test(r.msg));

function deps(c: Cenario): InboundTurn.InboundTurnDeps {
  return {
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "fake" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 4,
      queuedRetryDelayMs: 1000,
      respostaObsoletaTetoMs: 120_000,
      breaker: {
        exactFailureWarn: 2,
        exactFailureBlock: 5,
        sameToolFailureWarn: 3,
        sameToolFailureHalt: 8,
        noProgressWarn: 3,
        noProgressBlock: 5,
      },
    },
    log: logGravador,
    registry: m.createFakeRegistry(modelo as never),
    channel: () =>
      ({
        channel: "captura",
        send: async (envio: { body: string }): Promise<ChannelSendResult> => {
          if (c.canalFora) throw new Error("canal fora do ar");
          passos.push("fala com o cliente");
          corpos.push(envio.body);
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
    clock: () => c.agora ?? SEXTA,
    sleep: async () => {},
    embed: (async () => ({ embedding: Array<number>(1536).fill(0.1), model: "text-embedding-3-small" })) as never,
  };
}

// ── rodar ────────────────────────────────────────────────────────────────────

type Kind = "inbound_turn" | "followup_turn" | "case_reply_turn";
interface Desfecho {
  kind: Kind;
  jobId: string;
  erro: Error | null;
}

async function rodar(kind: Kind, payload: Record<string, unknown>, c: Cenario): Promise<Desfecho> {
  const { job } = await m.queue.enqueueJob(pool, ORG, { kind, leadId: CONTACT, payload, maxAttempts: 3 });
  const [claimed] = await m.queue.claimJobs(pool, { workerId: WORKER, maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  const handler = {
    inbound_turn: m.createInboundTurnHandler,
    followup_turn: m.createFollowupTurnHandler,
    case_reply_turn: m.createCaseReplyTurnHandler,
  }[kind](deps(c));
  passos = [];
  registros = [];
  try {
    await handler(claimed!, poolGravador(c), { workerId: WORKER });
    return { kind, jobId: job.id, erro: null };
  } catch (err) {
    return { kind, jobId: job.id, erro: err as Error };
  }
}

interface DeQuem {
  direcao: "inbound" | "outbound";
  via?: string;
  /** Id do agente que assinou a fala. */
  agente?: string;
  em?: Date;
}

async function mensagem(corpo: string, de: DeQuem = { direcao: "inbound" }): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at, metadata)
     values ($1,$2,$3,$4,$5,'text',$6,'delivered',$7,$8,
             coalesce($9::timestamptz, clock_timestamp()), coalesce($9::timestamptz, clock_timestamp()), $10::jsonb)`,
    [
      id,
      ORG,
      CONV,
      SESSION,
      CONTACT,
      de.direcao,
      corpo,
      de.via ?? "external_device",
      de.em ?? null,
      JSON.stringify(de.agente ? { ai_actor_id: de.agente } : {}),
    ],
  );
  return id;
}
const falaDaIa = (agente: string, em?: Date) =>
  mensagem("Já te falo", { direcao: "outbound", via: "ai", agente, ...(em ? { em } : {}) });

/** O turno de uma mensagem; sem `inboundId`, o cliente acabou de escrever `corpo`. */
async function responder(corpo: string, c: Cenario & { inboundId?: string } = {}): Promise<Desfecho> {
  const inboundId = c.inboundId ?? (await mensagem(corpo));
  return rodar(
    "inbound_turn",
    {
      conversation_id: CONV,
      contact_id: CONTACT,
      channel_session_id: SESSION,
      inbound_message_id: inboundId,
      crm_event_id: crypto.randomUUID(),
    },
    c,
  );
}

async function retomar(
  corpo = "Vou pensar e te falo",
  c: Cenario = {},
  extra: Record<string, unknown> = {},
): Promise<Desfecho> {
  await mensagem(corpo);
  const fronteira = await m.readCurrentServiceBoundary(pool, ORG, CONV);
  expect(fronteira, "a conversa do teste não tem fronteira de atendimento").not.toBeNull();
  return rodar("followup_turn", { service_boundary: fronteira, reason: "o cliente parou de responder", ...extra }, c);
}

/** A equipe respondeu o caso que o agente abriu; o agente repassa ao cliente. */
async function retornarCaso(corpo = "Vocês conseguem entregar na terça?", c: Cenario = {}): Promise<Desfecho> {
  await mensagem(corpo);
  await pool.query(
    `insert into agent_cases (id, organization_id, conversation_id, title, summary, blocker, status, closed_at)
     values ($1,$2,$3,'Entrega','cliente quer terça','prazo fora da tabela','resolved',now())`,
    [CASO, ORG, CONV],
  );
  return rodar("case_reply_turn", { case_id: CASO, action: "resolved", body: "Entregamos na terça sim." }, c);
}

/** Os turnos que não respondem uma mensagem nova. */
const SEM_MENSAGEM_NOVA = [
  ["follow-up", () => retomar()],
  ["retorno de caso", () => retornarCaso()],
] as const;
const TODO_TURNO = [["mensagem", () => responder("Oi")], ...SEM_MENSAGEM_NOVA] as const;

/** O teste do agente na tela ("Testar"): a mesma conversa, sem job e sem cliente do outro lado. */
async function testarNaTela(versao: string, corpo: string, c: Cenario = {}): Promise<Preview.PreviewResult> {
  const agent = await m.loadAgentVersionConfig(pool, ORG, AGENT, versao);
  expect(agent).not.toBeNull();
  const result = m.preview.newPreviewResult();
  passos = [];
  registros = [];
  await m.runAgentPreview(deps(c), poolGravador(c), {
    kind: "sandbox",
    organizationId: ORG,
    runId: crypto.randomUUID(),
    agent: agent!,
    contactId: null,
    channelId: SESSION,
    context: m.preview.scenarioContext([{ direction: "inbound", body: corpo, sent_at: SEXTA.toISOString() }]),
    result,
  });
  return result;
}

/** Pedidos que passam na frente de qualquer régua deste arquivo. */
const PEDIDOS = [
  ["pede uma pessoa", "Quero falar com um atendente", "requested_human"],
  ["pede para parar", "para de me mandar isso", "suspected_optout"],
] as const;

// ── leituras ─────────────────────────────────────────────────────────────────

const jobDe = async (jobId: string) =>
  (
    await pool.query<{
      status: string;
      attempts: number;
      last_error: string | null;
      locked_by: string | null;
      espera_ms: number;
    }>(
      `select status, attempts, last_error, locked_by,
              extract(epoch from run_after - now())::float * 1000 as espera_ms
         from job_queue where organization_id = $1 and id = $2`,
      [ORG, jobId],
    )
  ).rows[0]!;
const tracoDo = async (jobId: string) =>
  (
    await pool.query<{ status: string; messages_sent: number; error_message: string | null }>(
      "select status, messages_sent, error_message from agent_turn_traces where organization_id = $1 and job_id = $2",
      [ORG, jobId],
    )
  ).rows;
const passagens = async () =>
  (
    await pool.query<{ motivo_codigo: string }>(
      "select motivo_codigo from passagens_de_atendimento where organization_id = $1",
      [ORG],
    )
  ).rows.map((r) => r.motivo_codigo);

/** Terminou sem modelo, sem falar com o cliente e sem devolver o job: é decisão, não falha. */
async function esperaSilencio({ jobId, erro }: Desfecho): Promise<void> {
  expect(erro).toBeNull();
  expect(atendimentos).toBe(0);
  expect(corpos).toEqual([]);
  expect(passos).not.toContain("reagenda");
  expect(await passagens()).toEqual([]);
  expect(await tracoDo(jobId)).toEqual([{ status: "completed", messages_sent: 0, error_message: null }]);
}

/** O modelo atendeu e a resposta saiu. */
function esperaResposta({ erro }: Desfecho): void {
  expect(erro).toBeNull();
  expect(atendimentos).toBeGreaterThan(0);
  expect(corpos).toHaveLength(1);
  expect(paradas()).toEqual([]);
  expect(passos).not.toContain("reagenda");
}

const HORARIO = {
  motivo: "fora do horário de funcionamento do agente — turno adiado para a abertura da janela",
  erro: "fora do horário de funcionamento — job reagendado para a abertura da janela",
};
const INTERVALO = {
  motivo: "intervalo mínimo entre respostas do agente — turno adiado",
  erro: "intervalo mínimo entre respostas — job reagendado",
};

/** Devolvido à fila uma vez, sem gastar tentativa, para daqui a `esperaMs`. */
async function esperaAdiado({ jobId, erro }: Desfecho, esperaMs: number, por: typeof HORARIO): Promise<void> {
  expect(erro).toBeInstanceOf(m.JobSettledError);
  expect(erro!.message).toBe(por.erro);
  expect(atendimentos).toBe(0);
  expect(corpos).toEqual([]);
  expect(passos.filter((p) => p === "reagenda")).toHaveLength(1);
  const job = await jobDe(jobId);
  expect(job).toMatchObject({ status: "pending", attempts: 0, locked_by: null, last_error: por.motivo });
  expect(Math.abs(job.espera_ms - esperaMs)).toBeLessThan(30_000);
  expect(await tracoDo(jobId)).toEqual([{ status: "aborted", messages_sent: 0, error_message: por.erro }]);
}

/** O cliente foi avisado e a equipe recebeu a conversa, nesta ordem e sem o modelo. */
async function esperaPassagem({ erro }: Desfecho, motivo: string): Promise<void> {
  expect(erro).toBeNull();
  expect(atendimentos).toBe(0);
  expect(passos).toEqual(["fala com o cliente", "passa para a equipe"]);
  expect(await passagens()).toEqual([motivo]);
  expect(pedidosDeAviso).toEqual([]);
  expect(paradas()).toEqual([]);
}

// ── semente ──────────────────────────────────────────────────────────────────

beforeAll(async () => {
  const turno = await import("@/lib/agent-engine/agent/inbound-turn");
  m = {
    createInboundTurnHandler: turno.createInboundTurnHandler,
    runAgentPreview: turno.runAgentPreview,
    loadAgentVersionConfig: (await import("@/lib/agent-engine/agent/agent-config")).loadAgentVersionConfig,
    preview: await import("@/lib/agent-engine/agent/preview"),
    JobSettledError: turno.JobSettledError,
    createFollowupTurnHandler: (await import("@/lib/agent-engine/agent/followup-turn")).createFollowupTurnHandler,
    createCaseReplyTurnHandler: (await import("@/lib/agent-engine/agent/case-reply-turn")).createCaseReplyTurnHandler,
    queue: await import("@/lib/agent-engine/queue/queue"),
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
    readCurrentServiceBoundary: (await import("@/lib/atendimento/fronteira-server")).readCurrentServiceBoundary,
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'portoes-do-turno','Portões do Turno','Portões do Turno') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'portoes-do-turno','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt, kind)
     values ($1,$2,'Agente dos portões','você é um vendedor','mcp_agent') on conflict (id) do nothing`,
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
  atendimentos = 0;
  corpos = [];
  passos = [];
  registros = [];
  pedidosDeAviso = [];
  desfechoDoAviso = JA_AVISADO;
  for (const t of [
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
    `insert into contacts (id, organization_id, name, phone_number, tags)
     values ($1,$2,'Cliente dos portões','+5511900006365',array['cliente'])`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [CONV, ORG, CONTACT, SESSION],
  );
  await publicar({});
});

afterAll(async () => {
  await pool.end();
});

describe("sem régua nenhuma", () => {
  it.each(TODO_TURNO)("%s: o modelo atende, e nenhuma régua consulta o banco", async (_nome, turno) => {
    esperaResposta(await turno());
    expect(passosSemPais()).toEqual(["fala com o cliente"]);
  });

  it("número sem agente publicado: nenhuma régua barra nem consulta o banco", async () => {
    await pool.query("update ai_agents set published_version_id = null where id = $1", [AGENT]);
    esperaResposta(await responder("Oi"));
    expect(passosSemPais()).toEqual(["fala com o cliente"]);
  });
});

describe("quem pede uma pessoa ou pede para parar", () => {
  /** Sem palavras de passagem na tela, só a detecção do próprio turno decide. */
  const semPalavras: Agente = { palavrasDePassagem: [] };
  const PESSOA = "Quero falar com um atendente";
  const PARAR = "para de me mandar isso";
  const MENU = "Escolha uma opção:\n1 - Ver produtos\n2 - Segunda via\n4 - Falar com um atendente";

  const DESFECHO = {
    requested_human: {
      origem: "pedido_explicito",
      titulo: "Handoff humano solicitado — assumir a conversa",
      aviso: /chamando alguém da equipe|acionar uma pessoa do time|para um atendente humano/,
      log: "handoff humano acionado por pedido explícito do lead (detecção determinística)",
    },
    suspected_optout: {
      origem: "opt_out_provavel",
      titulo: "Suspeita de opt-out — assumir a conversa e pedir ao cliente a palavra que a regra reconhece",
      aviso: /Encaminhei seu pedido para uma pessoa da equipe confirmar\.$/,
      log: "possível opt-out detectado no inbound — bot silenciado e escalado ao humano",
    },
  } as const;
  type Motivo = keyof typeof DESFECHO;

  const passagem = async () =>
    (
      await pool.query<{ origem: string; motivo_codigo: string; notes: string; body: string; cliente_avisado: boolean }>(
        "select origem, motivo_codigo, notes, body, cliente_avisado from passagens_de_atendimento where organization_id = $1",
        [ORG],
      )
    ).rows;
  const naCentral = async () =>
    (
      await pool.query<{ title: string }>(
        "select title from agent_inbox_items where organization_id = $1 and kind = 'handoff'",
        [ORG],
      )
    ).rows.map((r) => r.title);
  const comAEquipe = async () =>
    (
      await pool.query<{ force_human: boolean; silenciada: boolean; motivo: string | null }>(
        `select c.force_human, v.bot_silenced_until = 'infinity' is true as silenciada, v.last_handoff_reason as motivo
           from contacts c join conversations v on v.contact_id = c.id where c.organization_id = $1`,
        [ORG],
      )
    ).rows[0]!;

  /** Tudo o que muda conforme o pedido: o texto ao cliente, a linha, a Central, o motivo gravado e o log. */
  async function esperaPedido(d: Desfecho, motivo: Motivo): Promise<void> {
    const quer = DESFECHO[motivo];
    await esperaPassagem(d, motivo);
    expect(corpos).toEqual([expect.stringMatching(quer.aviso)]);
    expect(await passagem()).toEqual([expect.objectContaining({ origem: quer.origem, cliente_avisado: true })]);
    expect(await naCentral()).toEqual([quer.titulo]);
    expect(await comAEquipe()).toEqual({ force_human: true, silenciada: true, motivo });
    const linhas = registros.filter((r) => Object.values(DESFECHO).some((x) => x.log === r.msg));
    expect(linhas).toEqual([
      { nivel: "info", msg: quer.log, campos: expect.objectContaining({ kind: d.kind, lead_avisado: true }) },
    ]);
    expect(await tracoDo(d.jobId)).toEqual([{ status: "completed", messages_sent: 0, error_message: null }]);
  }

  /** O modelo atendeu e a conversa continua no automático. */
  async function esperaAtendimento(d: Desfecho): Promise<void> {
    esperaResposta(d);
    expect(passosSemPais()).toEqual(["fala com o cliente"]);
    expect(await passagens()).toEqual([]);
    expect(await comAEquipe()).toEqual({ force_human: false, silenciada: false, motivo: null });
  }

  const COM_PEDIDO = [
    ["mensagem", responder],
    ["follow-up", retomar],
    ["retorno de caso", retornarCaso],
  ] as const;
  it.each(
    COM_PEDIDO.flatMap(([nome, turno]) => [
      [nome, "pessoa", turno, PESSOA, "requested_human"] as const,
      [nome, "parar", turno, PARAR, "suspected_optout"] as const,
    ]),
  )("%s com pedido de %s: avisa, passa para a equipe e não chama o modelo", async (_nome, _pedido, turno, corpo, motivo) => {
    await publicar(semPalavras);
    await esperaPedido(await turno(corpo), motivo);
  });

  it.each([
    ["pessoa", PESSOA, "requested_human"],
    ["parar", PARAR, "suspected_optout"],
  ] as const)("número sem agente publicado: o pedido de %s é ouvido do mesmo jeito", async (_nome, corpo, motivo) => {
    await pool.query("update ai_agents set published_version_id = null where id = $1", [AGENT]);
    await esperaPedido(await responder(corpo), motivo);
  });

  it.each([
    ["parar e depois pessoa", PARAR, PESSOA],
    ["pessoa e depois parar", PESSOA, PARAR],
  ] as const)("os dois pedidos na mesma rajada (%s): vale o de pessoa, uma vez só", async (_nome, antes, depois) => {
    await publicar(semPalavras);
    await mensagem(antes);
    await esperaPedido(await responder(depois), "requested_human");
    expect((await passagem())[0]?.notes).toBe(`${antes} ${depois}`);
  });

  it.each([
    ["pessoa, no começo", PESSOA, "Boa tarde", "requested_human"],
    ["pessoa, no fim", "Boa tarde", PESSOA, "requested_human"],
    ["parar, no começo", PARAR, "Boa tarde", "suspected_optout"],
    ["parar, no fim", "Boa tarde", PARAR, "suspected_optout"],
  ] as const)("o pedido é ouvido em qualquer ponto da rajada (%s)", async (_nome, antes, depois, motivo) => {
    await publicar(semPalavras);
    await mensagem(antes);
    await esperaPedido(await responder(depois), motivo);
  });

  it.each([
    ["pessoa", PESSOA],
    ["parar", PARAR],
  ] as const)("pedido de %s que já teve resposta não passa a conversa de novo", async (_nome, corpo) => {
    await publicar(semPalavras);
    await mensagem(corpo);
    await mensagem("Combinado!", { direcao: "outbound", via: "user" });
    await esperaAtendimento(await responder("Vocês abrem sábado?"));
  });

  it("o menu do robô do outro lado não é pedido de pessoa: o modelo atende", async () => {
    await publicar(semPalavras);
    await esperaAtendimento(await responder(MENU));
  });

  it("a saudação automática que responde ao nosso disparo não é pedido de pessoa", async () => {
    await publicar(semPalavras);
    // O atendimento começa no disparo, como na Prospecção; sem isto ele começaria na resposta.
    await pool.query("update conversations set service_started_at = now() where id = $1", [CONV]);
    await mensagem("Olá! Conhece a nossa loja?", { direcao: "outbound", via: "user" });
    await esperaAtendimento(await responder(PESSOA));
  });

  it("a palavra de passagem da tela passa a conversa, sem diferença de maiúscula", async () => {
    await publicar({ palavrasDePassagem: ["Gerência"] });
    await esperaPedido(await responder("chama a GERÊNCIA"), "requested_human");
  });

  it("a mesma frase sem a palavra na tela é atendida pelo modelo", async () => {
    await publicar(semPalavras);
    await esperaAtendimento(await responder("chama a GERÊNCIA"));
  });

  // Até a #6390 a palavra da tela valia dentro de um menu. Pelo doc 520 ela passou a ficar sob a
  // mesma guarda contra robô da regra própria do agente: o menu que contém a palavra é do robô
  // do outro lado, e o modelo atende. Quem pede a palavra fora de menu segue passando (caso acima).
  it("a palavra da tela dentro do menu do robô do outro lado não passa a conversa: o modelo atende", async () => {
    await publicar({ palavrasDePassagem: ["atendente"] });
    await esperaAtendimento(await responder(MENU));
  });

  it.each([
    ["pessoa", PESSOA],
    ["parar", PARAR],
    ["palavra da tela", "chama a gerência"],
  ] as const)("no teste da tela, o pedido (%s) é respondido pelo modelo e ninguém é chamado", async (_nome, corpo) => {
    const versao = await publicar({ palavrasDePassagem: ["gerência"] });
    const previa = await testarNaTela(versao, corpo);
    expect(atendimentos).toBeGreaterThan(0);
    expect(previa.candidates).toHaveLength(1);
    expect(corpos).toEqual([]);
    expect(passosSemPais()).toEqual([]);
    expect(await passagens()).toEqual([]);
    expect(await naCentral()).toEqual([]);
  });

  it.each([
    ["pessoa", PESSOA, "requested_human"],
    ["parar", PARAR, "suspected_optout"],
  ] as const)("aviso que não sai não segura a passagem (%s), e a equipe fica sabendo", async (_nome, corpo, motivo) => {
    await publicar(semPalavras);
    const { erro } = await responder(corpo, { canalFora: true });
    expect(erro).toBeNull();
    expect(atendimentos).toBe(0);
    expect(passos).toEqual(["passa para a equipe"]);
    expect(await passagem()).toEqual([expect.objectContaining({ motivo_codigo: motivo, cliente_avisado: false })]);
    expect(registros.find((r) => r.msg === DESFECHO[motivo].log)?.campos).toMatchObject({ lead_avisado: false });
  });

  it.each([
    ["pessoa", PESSOA, "requested_human"],
    ["parar", PARAR, "suspected_optout"],
  ] as const)("a equipe assume entre o pedido (%s) e o aviso: o cliente não é avisado, e a passagem fica registrada", async (_nome, corpo, motivo) => {
    await publicar(semPalavras);
    const { erro } = await responder(corpo, {
      antesDoAviso: () => pool.query("update contacts set force_human = true where id = $1", [CONTACT]),
    });
    expect(erro).toBeNull();
    expect(atendimentos).toBe(0);
    expect(passos).toEqual(["passa para a equipe"]);
    expect(await passagem()).toEqual([expect.objectContaining({ motivo_codigo: motivo, cliente_avisado: false })]);
    expect(await naCentral()).toEqual([DESFECHO[motivo].titulo]);
  });

  it.each([
    ["pessoa", PESSOA, "El cliente pidió hablar con una persona"],
    ["parar", PARAR, "El cliente parece haber pedido no recibir más mensajes"],
  ] as const)("quem assume (pedido de %s) lê o motivo, a fala literal e o resumo da conversa, no idioma da organização", async (_nome, corpo, porque) => {
    await publicar(semPalavras);
    await pool.query(
      `insert into lead_checkpoints (organization_id, contact_id, conversation_id, rolling_summary)
       values ($1,$2,$3,'Cliente orçou a mesa de jantar.')`,
      [ORG, CONTACT, CONV],
    );
    await pool.query("update organizations set locale = 'es' where id = $1", [ORG]);
    try {
      expect((await responder(corpo)).erro).toBeNull();
    } finally {
      await pool.query("update organizations set locale = default where id = $1", [ORG]);
    }
    const [linha] = await passagem();
    expect(linha?.notes).toBe(corpo);
    expect(linha?.body).toContain(corpo);
    expect(linha?.body).toContain("Cliente orçou a mesa de jantar.");
    expect(linha?.body).toContain(`Por qué la IA pasó la conversación: ${porque}`);
  });
});

describe("o público do agente", () => {
  it.each(TODO_TURNO)("%s: fora do público é silêncio, com o motivo no log", async (_nome, turno) => {
    await publicar({ filtros: { exclude_tags: SEM_CLIENTES } });
    const d = await turno();
    await esperaSilencio(d);
    expect(passos).toEqual([]);
    expect(paradas()).toEqual([
      {
        nivel: "info",
        msg: "turno pulado — nenhum agente publicado neste número atende ao público deste contato (#3722)",
        campos: expect.objectContaining({ job_id: d.jobId, conversation_id: CONV, kind: d.kind }),
      },
    ]);
  });

  it("dentro do público, atende", async () => {
    await publicar({ filtros: { exclude_tags: ["fornecedor"] } });
    esperaResposta(await responder("Oi"));
  });

  it.each(PEDIDOS)("quem %s é ouvido mesmo fora do público", async (_nome, corpo, motivo) => {
    await publicar({ filtros: { exclude_tags: SEM_CLIENTES } });
    await esperaPassagem(await responder(corpo), motivo);
  });
});

describe("o filtro de palavra-chave", () => {
  const filtro: Agente = { filtros: { keyword_regex: SO_ORCAMENTO } };

  it("mensagem sem a palavra: silêncio, com o agente, a versão e quantas mensagens julgou", async () => {
    const versao = await publicar(filtro);
    await mensagem("Oi");
    await esperaSilencio(await responder("Vocês abrem sábado?"));
    expect(passos).toEqual(["lê se já respondeu"]);
    expect(paradas()).toEqual([
      {
        nivel: "info",
        msg: "turno pulado — mensagem fora do filtro de palavra-chave da versão publicada",
        campos: expect.objectContaining({ agent_id: AGENT, agent_version_id: versao, mensagens_pendentes: 2 }),
      },
    ]);
  });

  it("a palavra em qualquer mensagem da rajada abre a conversa", async () => {
    await publicar(filtro);
    await mensagem("Quero um orçamento");
    esperaResposta(await responder("É para sábado"));
  });

  it("o agente que já respondeu neste atendimento segue respondendo sem a palavra", async () => {
    await publicar(filtro);
    await mensagem("Quero um orçamento");
    await falaDaIa(AGENT);
    esperaResposta(await responder("Tamanho M"));
  });

  it("a fala de outro agente não abre a conversa para este", async () => {
    await publicar(filtro);
    await mensagem("Quero um orçamento");
    await falaDaIa(crypto.randomUUID());
    await esperaSilencio(await responder("Tamanho M"));
  });

  it("sem mensagem por responder, julga a que abriu o job", async () => {
    await publicar(filtro);
    const inboundId = await mensagem("Vocês abrem sábado?");
    await mensagem("Abrimos sim!", { direcao: "outbound", via: "user" });
    await esperaSilencio(await responder("", { inboundId }));
    expect(paradas()[0]?.campos).toMatchObject({ mensagens_pendentes: 1 });
  });

  it("sem texto nenhum a julgar, atende: o filtro só cala quem ele leu", async () => {
    await publicar(filtro);
    const inboundId = await mensagem(" ");
    await mensagem("Abrimos sim!", { direcao: "outbound", via: "user" });
    esperaResposta(await responder("", { inboundId }));
    expect(passosSemPais()).toEqual(["lê se já respondeu", "fala com o cliente"]);
  });

  it.each(SEM_MENSAGEM_NOVA)("%s: não passa pelo filtro", async (_nome, turno) => {
    await publicar(filtro);
    esperaResposta(await turno());
    expect(passosSemPais()).toEqual(["fala com o cliente"]);
  });

  it.each(PEDIDOS)("quem %s sem a palavra do filtro é ouvido", async (_nome, corpo, motivo) => {
    await publicar(filtro);
    await esperaPassagem(await responder(corpo), motivo);
  });

  it("falha ao ler se já respondeu derruba o turno: a fila tenta de novo, e ninguém é calado por engano", async () => {
    await publicar(filtro);
    const { erro } = await responder("Tamanho M", { falhar: "lê se já respondeu" });
    expect(erro?.message).toMatch(/^falha injetada/);
    expect(erro).not.toBeInstanceOf(m.JobSettledError);
    expect(atendimentos).toBe(0);
    expect(paradas()).toEqual([]);
  });
});

describe("o horário de funcionamento", () => {
  const fechado: Agente = { filtros: { business_hours: SO_DE_MANHA } };
  const fechadoNoFeriado: Agente = {
    filtros: { business_hours: { ...SO_DE_MANHA, fechado_em_feriado_nacional: true } },
  };
  const noLog = (msg: string) => registros.filter((r) => r.msg === msg);

  it("fechado: pede o aviso com os textos do agente e só então devolve o job para a abertura", async () => {
    await publicar({
      filtros: { business_hours: { ...SO_DE_MANHA, notice: "Voltamos às 8h.", notice_feriado: "Hoje é feriado." } },
    });
    const d = await responder("Oi");
    await esperaAdiado(d, ATE_SEGUNDA_MS, HORARIO);
    expect(passos).toEqual(["aviso do horário", "reagenda"]);
    expect(pedidosDeAviso).toEqual([
      {
        organizationId: ORG,
        conversationId: CONV,
        contactId: CONTACT,
        channelSessionId: SESSION,
        texto: "Voltamos às 8h.",
        textoDeFeriado: "Hoje é feriado.",
        janela: SO_DE_MANHA,
        agora: SEXTA,
        ehFeriadoNacional: undefined,
      },
    ]);
    expect(noLog("aviso de fora do horário não enviado")[0]?.campos).toMatchObject({ motivo: "ja_avisado" });
    expect(paradas()).toEqual([
      {
        nivel: "info",
        msg: "turno adiado — fora do horário de funcionamento configurado na versão publicada",
        campos: expect.objectContaining({
          agent_id: AGENT,
          espera_ms: ATE_SEGUNDA_MS,
          janela: "08:00-12:00",
          feriado_nacional_hoje: null,
        }),
      },
    ]);
  });

  it("agente sem texto de aviso: pede do mesmo jeito, sem texto, e o log diz quando saiu", async () => {
    await publicar(fechado);
    desfechoDoAviso = { enviar: true, texto: "Voltamos às 8h." } as AvisoForaDoHorario.DecisaoDoAviso;
    await esperaAdiado(await responder("Oi"), ATE_SEGUNDA_MS, HORARIO);
    expect(pedidosDeAviso[0]).toMatchObject({ texto: null, textoDeFeriado: null });
    expect(noLog("aviso de fora do horário enviado")[0]?.campos).toMatchObject({ motivo: "enviado" });
  });

  it("aberto: atende sem aviso", async () => {
    await publicar({ filtros: { business_hours: { ...SO_DE_MANHA, end: "18:00" } } });
    esperaResposta(await responder("Oi"));
    expect(passosSemPais()).toEqual(["fala com o cliente"]);
  });

  it("aviso que falha não segura o adiamento, e o log guarda o erro cortado", async () => {
    await publicar(fechado);
    desfechoDoAviso = new Error(`canal fora do ar ${"x".repeat(300)}`);
    await esperaAdiado(await responder("Oi"), ATE_SEGUNDA_MS, HORARIO);
    const [falha] = noLog("aviso de fora do horário falhou — o turno segue adiado para a abertura");
    expect(falha).toMatchObject({ nivel: "warn", campos: { error: desfechoDoAviso.message.slice(0, 200) } });
  });

  it.each(SEM_MENSAGEM_NOVA)("%s: o horário do agente não adia", async (_nome, turno) => {
    await publicar(fechado);
    esperaResposta(await turno());
    expect(passosSemPais()).toEqual(["fala com o cliente"]);
  });

  it.each(PEDIDOS)("quem %s fora do horário é passado para a equipe agora", async (_nome, corpo, motivo) => {
    await publicar(fechado);
    await esperaPassagem(await responder(corpo), motivo);
  });

  it("mensagem fora do filtro não recebe aviso nem volta na abertura", async () => {
    await publicar({ filtros: { keyword_regex: SO_ORCAMENTO, business_hours: SO_DE_MANHA } });
    await esperaSilencio(await responder("Vocês abrem sábado?"));
    expect(passos).toEqual(["lê se já respondeu"]);
  });

  it("feriado com a opção ligada conta como dia fechado, e o aviso recebe o mesmo fato", async () => {
    await publicar(fechadoNoFeriado);
    await esperaAdiado(await responder("Oi", { agora: FERIADO }), 22 * HORA, HORARIO);
    expect(passos).toEqual(["lê o país", "aviso do horário", "reagenda"]);
    expect(pedidosDeAviso[0]).toMatchObject({ ehFeriadoNacional: true, agora: FERIADO });
    expect(paradas()[0]?.campos).toMatchObject({ espera_ms: 22 * HORA, feriado_nacional_hoje: true });
  });

  it("dia comum com a opção ligada: a abertura que cai no feriado é pulada", async () => {
    await publicar(fechadoNoFeriado);
    await esperaAdiado(await responder("Oi"), ATE_SEGUNDA_MS + 24 * HORA, HORARIO);
    expect(pedidosDeAviso[0]).toMatchObject({ ehFeriadoNacional: false });
    expect(paradas()[0]?.campos).toMatchObject({ feriado_nacional_hoje: false });
  });

  it("feriado com a opção desligada é dia comum", async () => {
    await publicar(fechado);
    esperaResposta(await responder("Oi", { agora: FERIADO }));
    expect(passosSemPais()).toEqual(["fala com o cliente"]);
  });

  it("falha ao ler o país: vale só a janela da semana", async () => {
    await publicar(fechadoNoFeriado);
    esperaResposta(await responder("Oi", { agora: FERIADO, falhar: "lê o país" }));
  });
});

describe("o intervalo mínimo entre respostas", () => {
  const respondeuHa = (ms: number) => falaDaIa(AGENT, new Date(SEXTA.getTime() - ms));

  it("dentro do intervalo: devolve o job para o instante em que ele vence", async () => {
    await publicar({ intervaloMs: DEZ_MIN });
    await respondeuHa(240_000);
    await esperaAdiado(await responder("E aí?"), 360_000, INTERVALO);
    expect(passos).toEqual(["lê a última resposta", "reagenda"]);
    expect(paradas()).toEqual([
      {
        nivel: "info",
        msg: "turno adiado — intervalo mínimo entre respostas da versão publicada",
        campos: expect.objectContaining({ agent_id: AGENT, espera_ms: 360_000 }),
      },
    ]);
  });

  it("intervalo vencido: atende", async () => {
    await publicar({ intervaloMs: DEZ_MIN });
    await respondeuHa(DEZ_MIN);
    esperaResposta(await responder("E aí?"));
    expect(passosSemPais()).toEqual(["lê a última resposta", "fala com o cliente"]);
  });

  it.each(SEM_MENSAGEM_NOVA)("%s: o intervalo não adia", async (_nome, turno) => {
    await publicar({ intervaloMs: DEZ_MIN });
    await respondeuHa(0);
    esperaResposta(await turno());
    expect(passosSemPais()).toEqual(["fala com o cliente"]);
  });

  it("falha ao medir: atende sem espera, com o erro cortado no log", async () => {
    await publicar({ intervaloMs: DEZ_MIN });
    await respondeuHa(0);
    esperaResposta(await responder("E aí?", { falhar: "lê a última resposta" }));
    const [falha] = registros.filter((r) => r.msg.startsWith("não consegui medir o intervalo"));
    expect(falha?.nivel).toBe("warn");
    expect(falha?.msg).toBe("não consegui medir o intervalo entre respostas — turno sem espera extra");
    expect(falha?.campos.error).toHaveLength(160);
  });

  it.each(PEDIDOS)("quem %s dentro do intervalo é atendido agora", async (_nome, corpo, motivo) => {
    await publicar({ intervaloMs: DEZ_MIN });
    await respondeuHa(0);
    await esperaPassagem(await responder(corpo), motivo);
  });
});

describe("o job que já é de outro claim", () => {
  /** O lease estourou no meio do turno e o mesmo worker pegou o job de novo. */
  const outroClaim = () =>
    pool.query(
      "update job_queue set locked_at = locked_at + interval '11 minutes' where organization_id = $1 and status = 'running'",
      [ORG],
    );

  it.each([
    ["horário", { filtros: { business_hours: { ...SO_DE_MANHA, fechado_em_feriado_nacional: true } } }, "lê o país"],
    ["intervalo", { intervaloMs: DEZ_MIN }, "lê a última resposta"],
  ] as const)("%s: o turno antigo não devolve o job do novo", async (_nome, agente, marco) => {
    await publicar(agente);
    await falaDaIa(AGENT, SEXTA);
    const { jobId, erro } = await responder("E aí?", { quando: [marco, outroClaim] });
    expect(erro).toBeInstanceOf(m.JobSettledError);
    expect(passos).toContain("reagenda");
    expect(await jobDe(jobId)).toMatchObject({ status: "running", locked_by: WORKER, last_error: null });
  });
});

describe("as réguas juntas", () => {
  it("fora do filtro e dentro do intervalo: silêncio, e o job não volta depois", async () => {
    await publicar({ filtros: { keyword_regex: SO_ORCAMENTO }, intervaloMs: DEZ_MIN });
    // A fala de outro agente conta para o intervalo e não abre a conversa no filtro deste.
    await falaDaIa(crypto.randomUUID(), SEXTA);
    await esperaSilencio(await responder("Vocês abrem sábado?"));
    expect(passos).toEqual(["lê se já respondeu"]);
  });

  it("fechado e dentro do intervalo: vale a abertura, com o aviso", async () => {
    await publicar({ filtros: { business_hours: SO_DE_MANHA }, intervaloMs: DEZ_MIN });
    await falaDaIa(AGENT, SEXTA);
    await esperaAdiado(await responder("E aí?"), ATE_SEGUNDA_MS, HORARIO);
    expect(passos).toEqual(["aviso do horário", "reagenda"]);
  });

  it("cada régua consulta o banco na sua vez: a resposta que entra no meio do turno ainda é vista", async () => {
    await publicar({
      filtros: {
        keyword_regex: SO_ORCAMENTO,
        business_hours: { ...SO_DE_MANHA, end: "18:00", fechado_em_feriado_nacional: true },
      },
      intervaloMs: DEZ_MIN,
    });
    const d = await responder("Quero um orçamento", {
      quando: ["lê o país", () => falaDaIa(AGENT, SEXTA)],
    });
    await esperaAdiado(d, DEZ_MIN, INTERVALO);
    expect(passos).toEqual(["lê se já respondeu", "lê o país", "lê a última resposta", "reagenda"]);
  });
});

describe("os três primeiros portões: pessoa na conversa, lista de teste e janela anti-ban", () => {
  /** Sexta, 23:30 em São Paulo: as duas janelas (resposta e disparo, 7h–22h) estão fechadas. */
  const NOITE = new Date("2026-09-05T02:30:00Z");
  /** Sábado, 7h e 8h em São Paulo. */
  const AS_7 = new Date("2026-09-05T10:00:00Z");
  const AS_8 = new Date("2026-09-05T11:00:00Z");
  const PESSOA = "a7e0de00-0636-4000-8000-0000000000aa";
  const OUTRO_CANAL = "a7e0de00-0636-4000-8000-0000000000ab";
  const OUTRA_CONVERSA = "a7e0de00-0636-4000-8000-0000000000ac";
  const ANTI_BAN = {
    log: "turno adiado — fora da janela anti-ban de envio",
    erro: "fora da janela anti-ban — job reagendado para a abertura da janela",
    motivo: "fora da janela anti-ban de envio — turno adiado para a abertura",
  };

  const sql = (q: string, p: unknown[] = []) => pool.query(q, p);
  const cala = () => sql("update conversations set bot_silenced_until = 'infinity' where id = $1", [CONV]);
  const tiraAutorizacao = () => sql("update contacts set ai_authorized_at = null where id = $1", [CONTACT]);
  /** Só quem foi autorizado fala com a IA neste número (`ai_gate = allowlist`). */
  const soAutorizados = async (autorizado: boolean) => {
    await sql(`update channel_sessions set metadata = '{"ai_gate":"allowlist"}' where id = $1`, [SESSION]);
    if (autorizado) await sql("update contacts set ai_authorized_at = now() - interval '1 day' where id = $1", [CONTACT]);
  };
  /** Chat do site com teto de uma resposta, visitante sem telefone e uma resposta da IA já dada. */
  const noTeto = async () => {
    await sql(
      `update channel_sessions set provider = 'webchat', webchat_public_key = 'chave-dos-portoes-0001',
              metadata = '{"webchat":{"teto_anonimo":1}}' where id = $1`,
      [SESSION],
    );
    await sql("update contacts set phone_number = null where id = $1", [CONTACT]);
    await mensagem("Olá", { direcao: "outbound", via: "ai" });
  };
  const janelas = (resposta: [number, number] | null, disparo: [number, number] | null = null) =>
    sql(
      `insert into channel_knobs (organization_id, channel_session_id, resposta_start_hour, resposta_end_hour,
                                  window_start_hour, window_end_hour)
       values ($1, $2, $3, $4, $5, $6)`,
      [ORG, SESSION, resposta?.[0] ?? null, resposta?.[1] ?? null, disparo?.[0] ?? null, disparo?.[1] ?? null],
    );
  const avisoDaJanela = (status = "open") =>
    sql(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id, status)
       values ($1, 'other', 'warn', 'antigo', 'antigo', 'janela_de_envio_fechada', $2, $3)`,
      [ORG, SESSION, status],
    );
  const avisosDaJanela = async () =>
    (
      await sql(
        `select status, body from agent_inbox_items
          where organization_id = $1 and ref_kind = 'janela_de_envio_fechada' and ref_id = $2 order by created_at`,
        [ORG, SESSION],
      )
    ).rows as Array<{ status: string; body: string }>;
  const pendente = async () =>
    (await sql("select metadata ? 'inbound_pendente_na_pausa' as p from conversations where id = $1", [CONV])).rows[0]
      .p as boolean;
  const autorizadaHaPouco = async () =>
    (await sql("select ai_authorized_at > now() - interval '1 minute' as novo from contacts where id = $1", [CONTACT]))
      .rows[0].novo as boolean | null;
  const rastroDo = async (jobId: string) =>
    (
      await sql(
        "select payload->'adiado_por_janela' as rastro, run_after from job_queue where organization_id = $1 and id = $2",
        [ORG, jobId],
      )
    ).rows[0] as { rastro: { tipo: string; janela: string; abertura: string } | null; run_after: Date };
  const log = (msg: string) => registros.filter((r) => r.msg === msg);
  /** A renovação da autorização é solta: espera ela chegar ao banco antes de ler. */
  const respiro = () => new Promise((r) => setTimeout(r, 50));

  /** Devolvido à fila pela janela anti-ban: sem modelo, sem mensagem, com rastro, aviso e traço. */
  async function esperaAdiadoPelaJanela(d: Desfecho, tipo: "resposta" | "disparo", abertura: Date): Promise<void> {
    expect(d.erro).toBeInstanceOf(m.JobSettledError);
    expect(d.erro!.message).toBe(ANTI_BAN.erro);
    expect(atendimentos).toBe(0);
    expect(corpos).toEqual([]);
    expect(passos.filter((p) => p === "reagenda")).toHaveLength(1);
    expect(await jobDe(d.jobId)).toMatchObject({ status: "pending", attempts: 0, locked_by: null, last_error: ANTI_BAN.motivo });
    const { rastro, run_after } = await rastroDo(d.jobId);
    expect(rastro).toMatchObject({ tipo, janela: expect.stringMatching(/^\d+h-\d+h$/) });
    expect(new Date(rastro!.abertura).getTime() - abertura.getTime()).toBeGreaterThanOrEqual(0);
    expect(new Date(rastro!.abertura).getTime() - abertura.getTime()).toBeLessThan(60_000);
    // `run_after` = agora do banco + (abertura − relógio do turno): a mesma abertura, vista do banco.
    const espera = new Date(rastro!.abertura).getTime() - NOITE.getTime();
    expect(Math.abs(run_after.getTime() - Date.now() - espera)).toBeLessThan(30_000);
    expect(log(ANTI_BAN.log)).toEqual([
      expect.objectContaining({
        campos: expect.objectContaining({ tipo: tipo === "resposta" ? "resposta" : "retomada", janela: rastro!.janela, abertura: rastro!.abertura }),
      }),
    ]);
    expect(await tracoDo(d.jobId)).toEqual([{ status: "aborted", messages_sent: 0, error_message: ANTI_BAN.erro }]);
  }

  beforeAll(async () => {
    await sql("insert into auth.users (id, email) values ($1, 'pessoa-dos-portoes@invariant.test') on conflict (id) do nothing", [PESSOA]);
    await sql(
      "insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, 'agent', now()) on conflict do nothing",
      [PESSOA, ORG],
    );
    await sql(
      `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
       values ($1,$2,'portoes-do-turno-2','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
      [OUTRO_CANAL, ORG],
    );
  });

  beforeEach(async () => {
    await sql("update channel_sessions set provider = 'waha', webchat_public_key = null, metadata = '{}' where id = $1", [SESSION]);
    await sql("delete from channel_knobs where organization_id = $1", [ORG]);
  });

  afterAll(async () => {
    await sql("update channel_sessions set provider = 'waha', webchat_public_key = null, metadata = '{}' where id = $1", [SESSION]);
    await sql("delete from channel_knobs where organization_id = $1", [ORG]);
  });

  // ── portão 1: uma pessoa na conversa ─────────────────────────────────────────

  it("pausa que chega entre a checagem do handler e a do turno: silêncio, e a mensagem fica pendente", async () => {
    const d = await responder("Oi", { quando: ["lê a pausa", cala, 2] });
    await esperaSilencio(d);
    expect(await pendente(), "a mensagem pulada não ficou pendente para a devolução").toBe(true);
    expect(log("turno pulado — lead em handoff humano (bot silenciado)")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ kind: "inbound_turn" }) }),
    ]);
  });

  it.each(SEM_MENSAGEM_NOVA)("%s com a conversa pausada: silêncio, e nada fica pendente", async (_nome, turno) => {
    await cala();
    const d = await turno();
    await esperaSilencio(d);
    expect(await pendente(), "só a mensagem do cliente deixa pendência").toBe(false);
    expect(log("turno pulado — lead em handoff humano (bot silenciado)")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ kind: d.kind }) }),
    ]);
  });

  it("a pausa em OUTRA conversa do mesmo contato não cala esta", async () => {
    await sql(
      `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group, bot_silenced_until)
       values ($1,$2,$3,$4,'open',false,'infinity')`,
      [OUTRA_CONVERSA, ORG, CONTACT, OUTRO_CANAL],
    );
    esperaResposta(await retomar());
  });

  it("falha ao ler a pausa no turno: o turno cai e a fila tenta de novo, sem o modelo", async () => {
    const d = await responder("Oi", { falhar: ["lê a pausa", 2] });
    expect(d.erro).not.toBeNull();
    expect(d.erro).not.toBeInstanceOf(m.JobSettledError);
    expect(atendimentos).toBe(0);
    expect(corpos).toEqual([]);
    expect(await tracoDo(d.jobId)).toEqual([expect.objectContaining({ status: "failed" })]);
  });

  it("falha ao gravar a pendência: o turno cai, para a mensagem não ficar sem rastro", async () => {
    const d = await responder("Oi", { quando: ["lê a pausa", cala, 2], falhar: ["marca a pendência", 1] });
    expect(d.erro).not.toBeNull();
    expect(d.erro).not.toBeInstanceOf(m.JobSettledError);
    expect(atendimentos).toBe(0);
    expect(await tracoDo(d.jobId)).toEqual([expect.objectContaining({ status: "failed" })]);
  });

  // ── portão 2: a lista de teste ───────────────────────────────────────────────

  it.each(SEM_MENSAGEM_NOVA)("%s fora da lista: silêncio, com o motivo no log", async (_nome, turno) => {
    await soAutorizados(false);
    const d = await turno();
    await esperaSilencio(d);
    expect(log("turno pulado — conversa não elegível para IA")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ kind: d.kind, motivo: "sem_autorizacao" }) }),
    ]);
  });

  it("autorização retirada entre o handler e o turno: silêncio, com o motivo", async () => {
    await soAutorizados(true);
    const d = await responder("Oi", { quando: ["lê a pausa", tiraAutorizacao, 2] });
    await esperaSilencio(d);
    expect(log("turno pulado — conversa não elegível para IA")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ kind: "inbound_turn", motivo: "sem_autorizacao" }) }),
    ]);
  });

  it("falha ao ler a lista no turno: segue para o modelo, com o aviso no log", async () => {
    await soAutorizados(false);
    const d = await retomar("Vou pensar e te falo", { falhar: ["lê a lista", 1] });
    esperaResposta(d);
    expect(log("checagem de elegibilidade falhou no turno — seguindo")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ error: FALHA_INJETADA.slice(0, 160) }) }),
    ]);
  });

  it("autorização com mais de 21 dias: silêncio, com o motivo", async () => {
    await soAutorizados(false);
    // 22 dias antes do relógio do turno, não do banco.
    await sql("update contacts set ai_authorized_at = $2::timestamptz - interval '22 days' where id = $1", [CONTACT, SEXTA]);
    const d = await retomar();
    await esperaSilencio(d);
    expect(log("turno pulado — conversa não elegível para IA")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ motivo: "autorizacao_expirada" }) }),
    ]);
  });

  it("a lista que não acha a conversa segue: não cala ninguém", async () => {
    await soAutorizados(false);
    esperaResposta(await retomar("Vou pensar e te falo", { vazio: ["lê a lista", 1] }));
    expect(log("turno pulado — conversa não elegível para IA")).toEqual([]);
    expect(log("checagem de elegibilidade falhou no turno — seguindo"), "a lista vazia não é falha").toEqual([]);
  });

  it("mensagem de quem está autorizado renova a autorização", async () => {
    await soAutorizados(true);
    esperaResposta(await responder("Oi"));
    await respiro();
    expect(await autorizadaHaPouco()).toBe(true);
  });

  it.each([
    ["follow-up de quem está autorizado", async () => { await soAutorizados(true); return retomar(); }],
    ["mensagem com o número aberto a todos", async () => {
      await sql("update contacts set ai_authorized_at = now() - interval '1 day' where id = $1", [CONTACT]);
      return responder("Oi");
    }],
  ] as const)("%s não renova a autorização", async (_nome, turno) => {
    esperaResposta(await turno());
    await respiro();
    expect(await autorizadaHaPouco()).toBe(false);
  });

  it("a renovação não ressuscita a autorização retirada enquanto ela ia ao banco", async () => {
    await soAutorizados(true);
    esperaResposta(await responder("Oi", { quando: ["renova a autorização", tiraAutorizacao] }));
    await respiro();
    expect(await autorizadaHaPouco()).toBeNull();
  });

  it("a renovação que falha não muda o turno", async () => {
    await soAutorizados(true);
    esperaResposta(await responder("Oi", { falhar: ["renova a autorização", 1] }));
    await respiro();
    expect(log("keep-alive da autorização de IA falhou")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ error: FALHA_INJETADA.slice(0, 120) }) }),
    ]);
  });

  it("teto do visitante anônimo numa mensagem: a escolta passa a conversa, sem o modelo", async () => {
    await noTeto();
    const d = await responder("Oi");
    expect(d.erro).toBeNull();
    expect(atendimentos).toBe(0);
    expect(await passagens()).toEqual(["teto_do_visitante_anonimo"]);
  });

  it("teto do visitante anônimo num follow-up: silêncio, com o motivo", async () => {
    await noTeto();
    const d = await retomar();
    await esperaSilencio(d);
    expect(log("turno pulado — conversa não elegível para IA")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ kind: "followup_turn", motivo: "teto_do_visitante_anonimo" }) }),
    ]);
  });

  it("teto do visitante anônimo com a janela fechada: a escolta espera a janela", async () => {
    await noTeto();
    const d = await responder("Oi", { agora: NOITE });
    await esperaAdiadoPelaJanela(d, "resposta", AS_7);
    expect(await passagens()).toEqual([]);
  });

  // ── portão 3: a janela anti-ban ──────────────────────────────────────────────

  it("mensagem fora da janela: volta para a fila na abertura da janela de resposta, com rastro e aviso na Central", async () => {
    await esperaAdiadoPelaJanela(await responder("Oi", { agora: NOITE }), "resposta", AS_7);
    // Sábado à noite, com o envio aos domingos ligado (o padrão): o texto é o da janela, não o do domingo.
    expect(await avisosDaJanela()).toEqual([
      expect.objectContaining({ status: "open", body: expect.stringMatching(/7h-22h.*e agora está fechada/) }),
    ]);
    expect(log("aviso de janela fechada aberto na Central")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ channel_session_id: SESSION }) }),
    ]);
  });

  it("cada tipo de turno volta na abertura da SUA janela", async () => {
    await janelas([8, 20]);
    await esperaAdiadoPelaJanela(await responder("Oi", { agora: NOITE }), "resposta", AS_8);
  });

  it("follow-up fora da janela volta na abertura da janela de disparo", async () => {
    await janelas([8, 20]);
    await esperaAdiadoPelaJanela(await retomar("Vou pensar e te falo", { agora: NOITE }), "disparo", AS_7);
  });

  it("retorno de caso fora da janela usa a janela de resposta", async () => {
    await janelas([8, 20]);
    await esperaAdiadoPelaJanela(await retornarCaso("Vocês conseguem entregar na terça?", { agora: NOITE }), "resposta", AS_8);
  });

  // Dois casos, e não um: o job do primeiro turno fica com o contato, e a fila não entrega o segundo.
  it("com a janela de resposta aberta e a de disparo fechada, a mensagem é respondida", async () => {
    await janelas([0, 24]);
    esperaResposta(await responder("Oi", { agora: NOITE }));
  });

  it("com a janela de resposta aberta e a de disparo fechada, o follow-up espera a de disparo", async () => {
    await janelas([0, 24]);
    await esperaAdiadoPelaJanela(await retomar("Vou pensar e te falo", { agora: NOITE }), "disparo", AS_7);
  });

  it("turno que não fala com o cliente não espera a janela", async () => {
    const d = await retomar("Vou pensar e te falo", { agora: NOITE }, { purpose: "classify" });
    expect(d.erro).not.toBeInstanceOf(m.JobSettledError);
    expect(passos).not.toContain("reagenda");
    expect(await avisosDaJanela()).toEqual([]);
  });

  it("com um aviso já aberto, o segundo adiamento não abre outro", async () => {
    await avisoDaJanela();
    await esperaAdiadoPelaJanela(await responder("Oi", { agora: NOITE }), "resposta", AS_7);
    expect(await avisosDaJanela()).toEqual([expect.objectContaining({ status: "open", body: "antigo" })]);
    expect(log("aviso de janela fechada aberto na Central")).toEqual([]);
  });

  it("o aviso que falha não segura o adiamento", async () => {
    await esperaAdiadoPelaJanela(await responder("Oi", { agora: NOITE, falhar: ["abre o aviso da janela", 1] }), "resposta", AS_7);
    expect(log("não consegui abrir o aviso de janela fechada")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ error: FALHA_INJETADA.slice(0, 120) }) }),
    ]);
  });

  it.each([
    ["ler a janela", "lê a janela"],
    ["reagendar", "reagenda"],
  ] as const)("falha ao %s: o turno cai, sem modelo e sem aviso", async (_nome, onde) => {
    const d = await responder("Oi", { agora: NOITE, falhar: onde === "reagenda" ? "reagenda" : [onde, 1] });
    expect(d.erro).not.toBeNull();
    expect(d.erro).not.toBeInstanceOf(m.JobSettledError);
    expect(atendimentos).toBe(0);
    expect(await avisosDaJanela()).toEqual([]);
  });

  it("janela aberta resolve o aviso que estava aberto", async () => {
    await avisoDaJanela();
    esperaResposta(await responder("Oi"));
    expect(await avisosDaJanela()).toEqual([expect.objectContaining({ status: "resolved" })]);
  });

  it("falha ao resolver o aviso não muda o turno", async () => {
    await avisoDaJanela();
    esperaResposta(await responder("Oi", { falhar: ["resolve o aviso da janela", 1] }));
    expect(log("não consegui resolver o aviso de janela fechada")).toEqual([
      expect.objectContaining({ campos: expect.objectContaining({ error: FALHA_INJETADA.slice(0, 120) }) }),
    ]);
  });

  it("o turno antigo não devolve à fila o job que o mesmo worker já pegou de novo", async () => {
    const outroClaim = () =>
      sql("update job_queue set locked_at = locked_at + interval '11 minutes' where organization_id = $1 and status = 'running'", [ORG]);
    const { jobId, erro } = await responder("Oi", { agora: NOITE, quando: ["reagenda", outroClaim] });
    expect(erro).toBeInstanceOf(m.JobSettledError);
    expect(await jobDe(jobId)).toMatchObject({ status: "running", locked_by: WORKER, last_error: null });
  });

  it("uma pessoa assume antes de o turno reagendar: o job fica com ela, e nada sai para o cliente", async () => {
    const assume = () => sql("select public.fn_conversation_assign($1, $2, $3, 'claim', null, false)", [ORG, CONV, PESSOA]);
    const d = await responder("Oi", { agora: NOITE, quando: ["lê a janela", assume, 1] });
    expect(d.erro).toBeInstanceOf(m.JobSettledError);
    expect(corpos).toEqual([]);
    expect(await jobDe(d.jobId)).toMatchObject({ status: "failed", last_error: "conversation_command_taken" });
  });

  // ── a ordem e a prévia ───────────────────────────────────────────────────────

  it("pausa, fora da lista e janela fechada: vale a pausa, e a janela nem é lida", async () => {
    await cala();
    await soAutorizados(false);
    const d = await retomar("Vou pensar e te falo", { agora: NOITE });
    await esperaSilencio(d);
    expect(log("turno pulado — lead em handoff humano (bot silenciado)")).toHaveLength(1);
    expect(log("turno pulado — conversa não elegível para IA")).toEqual([]);
    expect(await avisosDaJanela()).toEqual([]);
  });

  it("fora da lista e janela fechada: vale a lista, sem adiamento nem aviso", async () => {
    await soAutorizados(false);
    const d = await retomar("Vou pensar e te falo", { agora: NOITE });
    await esperaSilencio(d);
    expect(await avisosDaJanela()).toEqual([]);
  });

  it("a prévia não passa pelos três portões: com pausa, fora da lista e janela fechada, ela propõe a resposta", async () => {
    await cala();
    await soAutorizados(false);
    const versao = await publicar({});
    const r = await testarNaTela(versao, "Oi", { agora: NOITE });
    expect(atendimentos).toBeGreaterThan(0);
    expect(r.impediments).toEqual([]);
    expect(await avisosDaJanela()).toEqual([]);
    expect(log("turno pulado — lead em handoff humano (bot silenciado)")).toEqual([]);
    expect(log("checagem de elegibilidade falhou no turno — seguindo"), "a prévia nem lê a lista").toEqual([]);
  });
});
