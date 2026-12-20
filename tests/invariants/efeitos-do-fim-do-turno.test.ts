import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as FollowupTurn from "@/lib/agent-engine/agent/followup-turn";
import type * as StageClassifier from "@/lib/agent-engine/agent/stage-classifier";
import type * as Jailbreak from "@/lib/agent-engine/guardrails/jailbreak/classifier";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type { LogFields, Logger } from "@/lib/agent-engine/obs/logger";
import type * as Modulos from "@/lib/instalacao/modulos";
import type * as Fronteira from "@/lib/atendimento/fronteira-server";
import type { ChannelSendResult } from "@/lib/agent-engine/channel-adapter";

/**
 * OS EFEITOS PERSISTENTES DO FIM DO TURNO, pelo handler real e pelo banco real.
 *
 * Depois que o modelo fecha, o turno grava o checkpoint, enfileira o Operador,
 * escreve na timeline, recalcula a nota do negócio, registra a divergência de
 * estágio e, conforme o que aconteceu com o envio, conclui, cancela o job (veto
 * permanente) ou o devolve à fila (teto do dia). Este arquivo descreve esse
 * trecho pelo que fica no BANCO e pela ORDEM das escritas, e não pela forma do
 * código: é o que tem de continuar igual quando o trecho muda de arquivo (#636,
 * recorte 4).
 *
 * O pool que o turno recebe é o real com um gravador na frente: ele anota a
 * ordem das escritas que interessam e, quando o caso pede, faz UMA delas falhar.
 *
 * O teto do dia só alcança quem não é resposta (`pacing/engine.ts`), então os
 * casos de represamento rodam o handler do follow-up, que usa o mesmo núcleo.
 */

/** O módulo do roteiro é uma chave da instalação, lida pelo cliente do Supabase; aqui o caso a liga. */
let roteiroLigado = false;
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<typeof Modulos>()),
  moduloLigadoComMemo: async (_db: unknown, modulo: string) => modulo === "fluxos_atendimento" && roteiroLigado,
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
  max: 4,
});

const ORG = "f1a00636-0000-4000-8000-000000000001";
const CONTACT = "f1a00636-0000-4000-8000-000000000002";
/** Número com agente publicado e Operador ligado. */
const SESSION = "f1a00636-0000-4000-8000-000000000003";
/** Número com agente publicado e Operador desligado. */
const SESSION_SEM_OPERADOR = "f1a00636-0000-4000-8000-000000000004";
const CONV_SEM_AGENTE = "f1a00636-0000-4000-8000-00000000000d";
/** Número sem agente publicado: o turno responde com o playbook da plataforma. */
const SESSION_SEM_AGENTE = "f1a00636-0000-4000-8000-00000000000e";
const CONV = "f1a00636-0000-4000-8000-000000000005";
const CONV_SEM_OPERADOR = "f1a00636-0000-4000-8000-000000000006";
const AGENT = "f1a00636-0000-4000-8000-000000000007";
const AGENT_SEM_OPERADOR = "f1a00636-0000-4000-8000-000000000008";
const PIPELINE = "f1a00636-0000-4000-8000-000000000009";
const STAGE = "f1a00636-0000-4000-8000-00000000000a";
const NEGOCIO = "f1a00636-0000-4000-8000-00000000000b";
const ADMIN = "f1a00636-0000-4000-8000-00000000000c";
/** Número com casos humanos ligados. */
const SESSION_COM_CASOS = "f1a00636-0000-4000-8000-00000000000f";
const CONV_COM_CASOS = "f1a00636-0000-4000-8000-000000000010";
const AGENT_COM_CASOS = "f1a00636-0000-4000-8000-000000000011";
/** Número da API oficial: o único que oferece `send_template`. */
const SESSION_OFICIAL = "f1a00636-0000-4000-8000-000000000012";
const CONV_OFICIAL = "f1a00636-0000-4000-8000-000000000013";
const AGENT_OFICIAL = "f1a00636-0000-4000-8000-000000000014";
/** Casos ligados e a ferramenta de passagem desligada. */
const SESSION_SEM_PASSAGEM = "f1a00636-0000-4000-8000-000000000016";
const CONV_SEM_PASSAGEM = "f1a00636-0000-4000-8000-000000000017";
const AGENT_SEM_PASSAGEM = "f1a00636-0000-4000-8000-000000000018";
/** Material que o agente com casos consulta. */
const MATERIAL = "f1a00636-0000-4000-8000-000000000019";
const TRECHO = "f1a00636-0000-4000-8000-00000000001a";
const ROTEIRO = "f1a00636-0000-4000-8000-000000000015";

const WORKER = "fim-do-turno";
/** Sexta, 14:30 em São Paulo: dentro da janela de disparo e da de resposta. */
const INSTANTE = new Date("2026-09-04T17:30:00Z");

type Modules = {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  JobSettledError: typeof InboundTurn.JobSettledError;
  createFollowupTurnHandler: typeof FollowupTurn.createFollowupTurnHandler;
  STAGE_CLASSIFIER_INSTRUCTION: typeof StageClassifier.STAGE_CLASSIFIER_INSTRUCTION;
  JAILBREAK_INSTRUCTION: typeof Jailbreak.JAILBREAK_INSTRUCTION;
  queue: typeof Queue;
  createFakeRegistry: typeof Providers.createFakeRegistry;
  readCurrentServiceBoundary: typeof Fronteira.readCurrentServiceBoundary;
};
let m: Modules;

// ── modelo dublê ─────────────────────────────────────────────────────────────

const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const texto = (t: string) => ({
  content: [{ type: "text" as const, text: t }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage: USO,
  warnings: [],
});
const chamar = (toolName: string, input: Record<string, unknown>) => ({
  content: [
    { type: "tool-call" as const, toolCallId: `c-${crypto.randomUUID()}`, toolName, input: JSON.stringify(input) },
  ],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage: USO,
  warnings: [],
});
/** Resposta cortada no teto de tokens. */
const cortado = (t: string) => ({ ...texto(t), finishReason: { unified: "length" as const, raw: undefined } });
type Resposta = ReturnType<typeof texto> | ReturnType<typeof chamar> | ReturnType<typeof cortado>;
/** Como função, o passo faz algo acontecer fora do turno antes de o modelo responder. */
type Passo = Resposta | (() => Promise<Resposta>);

/** Corpo único: o anti-repetição veta a mesma cópia entre turnos. */
const enviar = () => chamar("send_message", { body: `Tudo certo por aqui (${crypto.randomUUID().slice(0, 8)}).` });

interface Fechamento {
  commitments?: string[];
  objections?: string[];
  next_action?: string | null;
  declaracao?: unknown;
}

interface Cenario {
  passos?: Passo[];
  fechamento?: Fechamento;
  /** O que o classificador auxiliar responde. */
  estagioSugerido?: string;
  goldenCandidates?: boolean;
  semOperador?: boolean;
  semAgente?: boolean;
  /** Número com casos humanos ligados. */
  comCasos?: boolean;
  /** Número da API oficial, com template aprovado. */
  oficial?: boolean;
  /** Um roteiro com uma pergunta pendente acompanha o contato. */
  roteiro?: boolean;
  /** Número com casos ligados em que o modelo não recebe `request_human_handoff`. */
  semPassagem?: boolean;
  /** Roda uma vez, quando o modelo começa a pensar. */
  antesDoModelo?: () => Promise<void>;
  /** Liga o classificador anti-manipulação, que responde este nível. */
  manipulacao?: "none" | "low" | "high";
  knobs?: Partial<InboundTurn.InboundTurnDeps["knobs"]>;
  canal?: () => ChannelSendResult | Promise<ChannelSendResult>;
  /** Escrita que falha: a primeira consulta que casar lança. */
  falhar?: RegExp[];
  /** O que a escrita que falha lança. */
  falharCom?: unknown;
  jev?: InboundTurn.InboundTurnDeps["jev"];
}

function modelo(c: Cenario) {
  const passos = [...(c.passos ?? [enviar(), texto("ok")])];
  let antes = c.antesDoModelo;
  return async (opts: { tools?: unknown[]; prompt?: unknown }) => {
    if ((opts.tools ?? []).length > 0) {
      await antes?.();
      antes = undefined;
      ultimaFita = (opts.prompt ?? []) as typeof ultimaFita;
      const passo = passos.shift() ?? texto("ok");
      return typeof passo === "function" ? await passo() : passo;
    }
    if (JSON.stringify(opts.prompt ?? "").includes(JSON.stringify(m.JAILBREAK_INSTRUCTION).slice(1, -1))) {
      return texto(JSON.stringify({ level: c.manipulacao ?? "none", reason: null }));
    }
    if (JSON.stringify(opts.prompt ?? "").includes(JSON.stringify(m.STAGE_CLASSIFIER_INSTRUCTION).slice(1, -1))) {
      return texto(c.estagioSugerido ?? "não sei");
    }
    return texto(
      JSON.stringify({
        commitments: c.fechamento?.commitments ?? [],
        objections: c.fechamento?.objections ?? [],
        next_action: c.fechamento?.next_action ?? null,
        rolling_summary: "resumo do turno",
        ...(c.fechamento?.declaracao !== undefined ? { declaracao: c.fechamento.declaracao } : {}),
      }),
    );
  };
}

/** A pergunta que o roteiro tem por fazer. */
const PERGUNTA = "Qual é o seu nome completo, por favor?";

// ── o gravador na frente do pool ─────────────────────────────────────────────

const ESCRITAS: ReadonlyArray<readonly [string, (sql: string, params: unknown[]) => boolean]> = [
  ["checkpoint", (s) => /insert into lead_checkpoints/i.test(s)],
  ["operador", (s, p) => /insert into job_queue/i.test(s) && p.includes("operator_turn")],
  ["timeline", (s) => /insert into crm_lead_activities/i.test(s)],
  // Sem sinal bastante o escritor APAGA a nota em vez de gravar: as duas são recálculo.
  ["nota", (s) => /(insert into|update) crm_lead_scores/i.test(s)],
  ["divergencia", (s) => /insert into public\.golden_candidates/i.test(s)],
  ["cancelamento", (s) => /update job_queue\s+set status = 'failed', locked_by = null/i.test(s)],
  ["reagendamento", (s) => /update job_queue\s+set status = 'pending'/i.test(s)],
  ["aviso", (s) => /insert into agent_inbox_items/i.test(s)],
];

let escritas: string[] = [];
/**
 * As escritas do FIM do turno: do checkpoint em diante. As ferramentas também
 * avisam e escrevem na timeline, antes dele (espelho de etapa, envio vetado).
 */
const doFim = (): string[] => escritas.slice(Math.max(0, escritas.indexOf("checkpoint")));

/** Mais longa que o corte do log (120): o texto do banco pode carregar dado do cliente. */
const FALHA = `falha injetada ${"x".repeat(200)}`;

function poolGravador(falhar: RegExp[], falharCom: unknown = new Error(FALHA)): pg.Pool {
  const query = async (sql: unknown, params?: unknown[]) => {
    const s = typeof sql === "string" ? sql : ((sql as { text?: string }).text ?? "");
    const p = params ?? [];
    for (const [nome, casa] of ESCRITAS) if (casa(s, p)) escritas.push(nome);
    if (falhar.some((re) => re.test(`${s} ${JSON.stringify(p)}`))) throw falharCom;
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

/** O que o turno registrou: numa VPS, o log do worker é o único sinal de um efeito que falhou. */
let registros: Array<{ nivel: string; msg: string; campos: LogFields }> = [];
const anotar = (nivel: string) => (msg: string, campos: LogFields = {}) => {
  registros.push({ nivel, msg, campos });
};
const logGravador: Logger = { info: anotar("info"), warn: anotar("warn"), error: anotar("error") };
/** Os campos da única linha com esta mensagem; `undefined` se ela não saiu. */
function registro(nivel: string, msg: string): LogFields | undefined {
  const achados = registros.filter((x) => x.nivel === nivel && x.msg === msg);
  expect(achados.length, `"${msg}" saiu ${achados.length} vezes`).toBeLessThanOrEqual(1);
  return achados[0]?.campos;
}

// ── rodar um turno ───────────────────────────────────────────────────────────

let enviados = 0;
/** O corpo do que o canal aceitou, na ordem. */
let corpos: string[] = [];
/** O número de ordem que cada envio levou ao canal: é ele que o ledger usa contra duplicata. */
let ordens: number[] = [];
/** A última fita que o modelo leu com ferramentas na mão. */
let ultimaFita: Array<{ role: string; content: unknown }> = [];
/** O que as ferramentas devolveram ao modelo. */
const resultados = (): string => JSON.stringify(ultimaFita.filter((x) => x.role === "tool").map((x) => x.content));
const saiu = (): ChannelSendResult => {
  enviados += 1;
  return { kind: "sent", idempotencyKey: `k-${crypto.randomUUID()}`, messageId: `m-${crypto.randomUUID()}` } as ChannelSendResult;
};

function deps(c: Cenario): InboundTurn.InboundTurnDeps {
  return {
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "fake" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
      queuedRetryDelayMs: 1000,
      goldenCandidates: c.goldenCandidates ?? true,
      respostaObsoletaTetoMs: 120_000,
      ...(c.estagioSugerido !== undefined ? { stageClassifier: {} } : {}),
      ...(c.manipulacao !== undefined ? { jailbreak: {} } : {}),
      ...c.knobs,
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
    registry: m.createFakeRegistry(modelo(c) as never),
    channel: () =>
      ({
        channel: "captura",
        send: async (envio: { body: string; seq: number }) => {
          ordens.push(envio.seq);
          const desfecho = await (c.canal ?? saiu)();
          if (desfecho.kind === "sent") corpos.push(envio.body);
          return desfecho;
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => INSTANTE,
    sleep: async () => {},
    embed: (async () => ({ embedding: Array<number>(1536).fill(0.1), model: "text-embedding-3-small" })) as never,
    ...(c.jev !== undefined ? { jev: c.jev } : {}),
  };
}

async function mensagemDoCliente(corpo: string, conversa = CONV, sessao = SESSION): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered',$6,'external_device', now())`,
    [id, ORG, conversa, sessao, CONTACT, corpo],
  );
  return id;
}

interface Desfecho {
  jobId: string;
  erro: Error | null;
}

async function rodar(
  kind: "inbound_turn" | "followup_turn",
  payload: Record<string, unknown>,
  c: Cenario,
): Promise<Desfecho> {
  // O turno anterior pode ter deixado job derivado: o claim tem de pegar ESTE.
  await pool.query("update job_queue set status = 'done', locked_by = null, locked_at = null where organization_id = $1 and status in ('pending','running')", [ORG]);
  const { job } = await m.queue.enqueueJob(pool, ORG, { kind, leadId: CONTACT, payload, maxAttempts: 3 });
  const [claimed] = await m.queue.claimJobs(pool, { workerId: WORKER, maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  const handler =
    kind === "inbound_turn" ? m.createInboundTurnHandler(deps(c)) : m.createFollowupTurnHandler(deps(c));
  escritas = [];
  registros = [];
  try {
    await handler(claimed!, poolGravador(c.falhar ?? [], c.falharCom), { workerId: WORKER });
    return { jobId: job.id, erro: null };
  } catch (err) {
    return { jobId: job.id, erro: err as Error };
  }
}

async function responder(c: Cenario = {}): Promise<Desfecho> {
  const [conversa, sessao] = c.semAgente
    ? [CONV_SEM_AGENTE, SESSION_SEM_AGENTE]
    : c.semOperador
      ? [CONV_SEM_OPERADOR, SESSION_SEM_OPERADOR]
      : c.comCasos
        ? [CONV_COM_CASOS, SESSION_COM_CASOS]
        : c.semPassagem
          ? [CONV_SEM_PASSAGEM, SESSION_SEM_PASSAGEM]
          : c.oficial
            ? [CONV_OFICIAL, SESSION_OFICIAL]
            : [CONV, SESSION];
  // Janela de 24 h aberta: sem isto o texto livre cairia por ela no canal oficial.
  if (c.oficial) await pool.query("update conversations set last_inbound_at = now() where id = $1", [CONV_OFICIAL]);
  roteiroLigado = c.roteiro === true;
  if (roteiroLigado) await comecarRoteiro();
  const msg = await mensagemDoCliente("Quero saber do plano anual", conversa, sessao);
  return rodar(
    "inbound_turn",
    {
      conversation_id: conversa,
      contact_id: CONTACT,
      channel_session_id: sessao,
      inbound_message_id: msg,
      crm_event_id: crypto.randomUUID(),
    },
    c,
  );
}

/** O contato já está num roteiro com uma pergunta por fazer. */
async function comecarRoteiro(): Promise<void> {
  const grafo = {
    nodes: [
      { id: "t", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
      {
        id: "c1",
        type: "collect",
        label: "Nome",
        position: { x: 0, y: 0 },
        config: { key: "nome_completo", label: "Nome completo", type: "text", required: true, question: PERGUNTA },
      },
      { id: "e", type: "end", label: "Fim", position: { x: 0, y: 0 }, config: { outcome: "converted" } },
    ],
    edges: [
      { id: "a", source: "t", target: "c1", priority: 0, condition: { type: "always" } },
      { id: "b", source: "c1", target: "e", priority: 0, condition: { type: "always" } },
    ],
    settings: {},
  };
  await pool.query(
    `insert into followup_flow_pointers (id, organization_id, name, status, surface)
     values ($1,$2,'Cadastro','active','atendimento') on conflict (id) do nothing`,
    [ROTEIRO, ORG],
  );
  await pool.query(
    `with v as (insert into followup_flow_versions (organization_id, pointer_id, graph) values ($1,$2,$3::jsonb) returning id)
     insert into followup_enrollments (organization_id, pointer_id, version_id, contact_id, current_node_id, status, next_eval_at)
     select $1, $2, id, $4, 't', 'coletando', null from v`,
    [ORG, ROTEIRO, JSON.stringify(grafo), CONTACT],
  );
}

async function retomar(c: Cenario = {}): Promise<Desfecho> {
  const fronteira = await m.readCurrentServiceBoundary(pool, ORG, c.comCasos ? CONV_COM_CASOS : CONV);
  expect(fronteira, "a conversa do teste não tem fronteira de atendimento").not.toBeNull();
  return rodar("followup_turn", { service_boundary: fronteira, reason: "o cliente parou de responder" }, c);
}

/** O número bateu o teto do dia: `n` disparos cabem, o seguinte é vetado. */
async function tetoDoDia(n: number): Promise<void> {
  await pool.query(
    `insert into channel_knobs (organization_id, channel_session_id, throttle_ms, jitter_max_ms, warmup_daily_caps)
     values ($1,$2,0,0,$3::jsonb)`,
    [ORG, SESSION, JSON.stringify([{ minAgeDays: 0, cap: n }])],
  );
}

// ── leituras ─────────────────────────────────────────────────────────────────

async function linhas<T extends pg.QueryResultRow>(sql: string, params: unknown[] = [ORG]): Promise<T[]> {
  return (await pool.query<T>(sql, params)).rows;
}
const checkpointDo = (jobId: string) =>
  linhas(
    `select contact_id, commitments, objections, next_action, rolling_summary, declaracao
       from lead_checkpoints where organization_id = $1 and job_id = $2`,
    [ORG, jobId],
  );
const operadoresDo = (jobId: string) =>
  linhas<{ contact_id: string; payload: Record<string, unknown> }>(
    `select contact_id, payload from job_queue
      where organization_id = $1 and kind = 'operator_turn' and source_event_id = $2`,
    [ORG, jobId],
  );
const atividades = () =>
  linhas<{ lead_id: string; source_module: string; source_id: string; actor_agent_id: string | null; reason: string; evidence: unknown; payload: unknown }>(
    `select lead_id, source_module, source_id, actor_agent_id, reason, evidence, payload
       from crm_lead_activities where organization_id = $1 and type = 'ai_turn' order by created_at`,
  );
const avisos = () =>
  linhas<{ kind: string; severity: string; title: string; body: string; ref_kind: string; ref_id: string }>(
    `select kind, severity, title, body, ref_kind, ref_id from agent_inbox_items where organization_id = $1 order by created_at`,
  );
const tracoDo = (jobId: string) =>
  linhas<{ status: string; messages_sent: number; model: string | null; error_code: string | null }>(
    `select status, messages_sent, model, error_code from agent_turn_traces where organization_id = $1 and job_id = $2`,
    [ORG, jobId],
  );
const jobDe = async (jobId: string) =>
  (
    await linhas<{ status: string; attempts: number; last_error: string | null; locked_by: string | null; espera_s: number }>(
      `select status, attempts, last_error, locked_by, extract(epoch from run_after - now())::float as espera_s
         from job_queue where organization_id = $1 and id = $2`,
      [ORG, jobId],
    )
  )[0]!;

// ── semente ──────────────────────────────────────────────────────────────────

beforeAll(async () => {
  const turno = await import("@/lib/agent-engine/agent/inbound-turn");
  m = {
    createInboundTurnHandler: turno.createInboundTurnHandler,
    JobSettledError: turno.JobSettledError,
    createFollowupTurnHandler: (await import("@/lib/agent-engine/agent/followup-turn")).createFollowupTurnHandler,
    STAGE_CLASSIFIER_INSTRUCTION: (await import("@/lib/agent-engine/agent/stage-classifier"))
      .STAGE_CLASSIFIER_INSTRUCTION,
    JAILBREAK_INSTRUCTION: (await import("@/lib/agent-engine/guardrails/jailbreak/classifier")).JAILBREAK_INSTRUCTION,
    queue: await import("@/lib/agent-engine/queue/queue"),
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
    readCurrentServiceBoundary: (await import("@/lib/atendimento/fronteira-server")).readCurrentServiceBoundary,
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'fim-do-turno','Fim do Turno','Fim do Turno') on conflict (id) do nothing`,
    [ORG],
  );
  for (const [sessao, nome] of [
    [SESSION, "fim-do-turno-session"],
    [SESSION_SEM_OPERADOR, "fim-do-turno-sem-operador-session"],
    [SESSION_SEM_AGENTE, "fim-do-turno-sem-agente-session"],
    [SESSION_COM_CASOS, "fim-do-turno-com-casos-session"],
    [SESSION_SEM_PASSAGEM, "fim-do-turno-sem-passagem-session"],
  ] as const) {
    await pool.query(
      `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
       values ($1,$2,$3,'WORKING','\\x00'::bytea) on conflict (id) do nothing`,
      [sessao, ORG, nome],
    );
  }
  await pool.query(
    `insert into channel_sessions (id, organization_id, provider, meta_phone_number_id, meta_waba_id,
                                   status, webhook_secret_encrypted)
     values ($1,$2,'meta_cloud','636','63600','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION_OFICIAL, ORG],
  );
  await pool.query(
    `insert into meta_templates (organization_id, waba_id, name, language, status, category,
                                 components, parameter_format, contract_hash)
     values ($1,'63600','retomada','pt_BR','APPROVED','MARKETING',
       '[{"type":"BODY","text":"Oi {{1}}, tudo certo?"}]'::jsonb,'POSITIONAL','h-636') on conflict do nothing`,
    [ORG],
  );
  for (const [agente, sessao, operador, comCasos, passagem] of [
    [AGENT, SESSION, true, false, true],
    [AGENT_SEM_OPERADOR, SESSION_SEM_OPERADOR, false, false, true],
    [AGENT_COM_CASOS, SESSION_COM_CASOS, false, true, true],
    [AGENT_SEM_PASSAGEM, SESSION_SEM_PASSAGEM, false, true, false],
    [AGENT_OFICIAL, SESSION_OFICIAL, false, false, true],
  ] as const) {
    await pool.query(
      `insert into ai_agents (id, organization_id, name, system_prompt, kind)
       values ($1,$2,$3,'você é um vendedor','mcp_agent') on conflict (id) do nothing`,
      [agente, ORG, `Agente ${agente.slice(-2)}`],
    );
    const { rows } = await pool.query<{ id: string }>(
      `insert into ai_agent_versions (organization_id, agent_id, version_number, system_prompt,
                                      provider, model, channel_session_id, status, published_at, operator_enabled,
                                      cases_enabled, handoff_tool_enabled, followup, knowledge_source_ids)
       values ($1,$2,1,'você é um vendedor','anthropic','claude-do-fim-do-turno',$3,'published',now(),$4,$5,$6,
               '{"callback_enabled":true}'::jsonb, $7::uuid[])
       returning id`,
      [ORG, agente, sessao, operador, comCasos, passagem, agente === AGENT_COM_CASOS ? [MATERIAL] : []],
    );
    await pool.query("update ai_agents set published_version_id = $1 where id = $2", [rows[0]!.id, agente]);
  }
  await pool.query(
    `with fonte as (
       insert into ai_knowledge_sources (id, organization_id, agent_id, source_type, name, status)
       values ($1,$2,$3,'faq','Horários','ready') returning id),
     versao as (
       insert into ai_knowledge_versions (organization_id, agent_id, version_number, is_active)
       values ($2,$3,1,true) returning id),
     trecho as (
       insert into ai_chunks (id, organization_id, knowledge_source_id, kb_version_id, position, content,
                              content_hash, token_count, embedding, metadata)
       select $4, $2, fonte.id, versao.id, 0, 'O atendimento começa às nove horas.', 'h-636', 12,
              array_fill(0.1::real, array[1536])::vector, '{}' from fonte, versao)
     select id from versao`,
    [MATERIAL, ORG, AGENT_COM_CASOS, TRECHO],
  );
  await pool.query(
    `update ai_knowledge_sources s set active_kb_version_id = v.id
       from ai_knowledge_versions v where v.agent_id = s.agent_id and s.id = $1`,
    [MATERIAL],
  );
  await pool.query(
    `insert into crm_pipelines (id, organization_id, name, slug) values ($1,$2,'Vendas','fim-do-turno')
     on conflict do nothing`,
    [PIPELINE, ORG],
  );
  await pool.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
     values ($1,$2,$3,'Novo','novo',1000) on conflict do nothing`,
    [STAGE, ORG, PIPELINE],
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
  corpos = [];
  ordens = [];
  ultimaFita = [];
  for (const t of [
    "agent_case_events",
    "agent_cases",
    "followup_enrollment_events",
    "followup_enrollments",
    "promise_table_pointers",
    "org_guardrail_layers",
    "golden_candidates",
    "jev_observacoes",
    "crm_lead_activities",
    "crm_lead_scores",
    "crm_leads",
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
    "channel_knobs",
    "conversations",
    "contacts",
  ]) {
    await pool.query(`delete from ${t} where organization_id = $1`, [ORG]);
  }
  await pool.query("update organizations set settings = '{}'::jsonb where id = $1", [ORG]);
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Cliente do fim','+5511900000636')`,
    [CONTACT, ORG],
  );
  for (const [conversa, sessao] of [
    [CONV, SESSION],
    [CONV_SEM_OPERADOR, SESSION_SEM_OPERADOR],
    [CONV_SEM_AGENTE, SESSION_SEM_AGENTE],
    [CONV_COM_CASOS, SESSION_COM_CASOS],
    [CONV_SEM_PASSAGEM, SESSION_SEM_PASSAGEM],
    [CONV_OFICIAL, SESSION_OFICIAL],
  ] as const) {
    await pool.query(
      `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
       values ($1,$2,$3,$4,'ai_handling',false)`,
      [conversa, ORG, CONTACT, sessao],
    );
  }
  await pool.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status)
     values ($1,$2,$3,$4,$5,'Negócio do fim','open')`,
    [NEGOCIO, ORG, PIPELINE, STAGE, CONTACT],
  );
});

afterAll(async () => {
  await pool.end();
});

const COM_PROMESSA = {
  intencoes: [],
  promessas: [{ o_que: "te aviso amanhã", prazo: null }],
  nada_a_declarar: false,
};
const AVANCA = chamar("update_lead_state", {
  stage: "contacted",
  qualification: { budget: "10 mil", authority: "é o dono", need: "plano anual" },
  reason: "respondeu o preço",
});

/** Um aviso do mesmo tipo já aberto, sobre OUTRA conversa: não pode calar o desta. */
async function avisoDeOutraConversa(kind: "promise_unfulfilled" | "handoff"): Promise<void> {
  await pool.query(
    `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
     values ($1,$2,'warn','De outra conversa','De outra conversa','conversation',$3)`,
    [ORG, kind, CONV_SEM_AGENTE],
  );
}
const avisosDesta = async () => (await avisos()).filter((a) => a.ref_id === CONV);

describe("turno que respondeu", () => {
  it("grava os cinco efeitos, com o conteúdo e na ordem de hoje", async () => {
    const { jobId, erro } = await responder({
      passos: [AVANCA, enviar(), texto("ok")],
      estagioSugerido: "negotiating",
      fechamento: {
        commitments: ["mandar a tabela"],
        objections: ["achou caro"],
        next_action: "ligar na terça",
        declaracao: COM_PROMESSA,
      },
    });
    expect(erro).toBeNull();
    expect(enviados).toBe(1);

    // A ordem é contrato: o Operador lê o checkpoint, e a nota também.
    expect(doFim()).toEqual(["checkpoint", "operador", "timeline", "nota", "divergencia"]);

    expect(await checkpointDo(jobId)).toEqual([
      {
        contact_id: CONTACT,
        commitments: ["mandar a tabela"],
        objections: ["achou caro"],
        next_action: "ligar na terça",
        rolling_summary: "resumo do turno",
        declaracao: COM_PROMESSA,
      },
    ]);

    const operadores = await operadoresDo(jobId);
    expect(operadores).toHaveLength(1);
    expect(operadores[0]!.contact_id).toBe(CONTACT);
    expect(operadores[0]!.payload).toMatchObject({ conversation_id: CONV, origin_job_id: jobId, agent_id: AGENT });

    const [fechamento] = await linhas<{ id: string }>(
      "select id from llm_calls where organization_id = $1 and job_id = $2 and purpose = 'checkpoint'",
      [ORG, jobId],
    );
    expect(await atividades()).toEqual([
      {
        lead_id: NEGOCIO,
        source_module: "agent",
        source_id: jobId,
        actor_agent_id: AGENT,
        reason: "Nova objeção: achou caro · Novo compromisso: mandar a tabela · Próxima ação: ligar na terça",
        evidence: { llm_call_ids: [fechamento!.id] },
        payload: {
          added_commitments: ["mandar a tabela"],
          added_objections: ["achou caro"],
          next_action_changed: true,
        },
      },
    ]);

    const notas = await linhas<{ lead_id: string; ai_probability: number | null }>(
      "select lead_id, ai_probability from crm_lead_scores where organization_id = $1",
    );
    expect(notas).toHaveLength(1);
    expect(notas[0]!.lead_id).toBe(NEGOCIO);
    expect(notas[0]!.ai_probability).not.toBeNull();

    expect(
      await linhas(
        `select lead_id, job_id, fonte, estagio_sugerido, estagio_confirmado
           from golden_candidates where organization_id = $1`,
      ),
    ).toEqual([
      {
        lead_id: CONTACT,
        job_id: jobId,
        fonte: "stage_classifier_divergence",
        estagio_sugerido: "negotiating",
        estagio_confirmado: "contacted",
      },
    ]);

    expect(await tracoDo(jobId)).toEqual([
      { status: "completed", messages_sent: 1, model: "claude-do-fim-do-turno", error_code: null },
    ]);
    expect(registro("info", "turno do operador enfileirado")).toMatchObject({ deduped: false });
    const nota = registro("info", "score do negócio recalculado");
    expect(nota).toMatchObject({ lead_id: NEGOCIO, gravou: true });
    expect(nota).not.toHaveProperty("motivo");
    expect(registro("info", "checkpoint sem negócio para pendurar: registrado no event_log")).toBeUndefined();
    // Quem conclui o job é o worker, não o turno.
    expect((await jobDe(jobId)).status).toBe("running");
  });

  it("a timeline recebe o que mudou desde o checkpoint ANTERIOR; a nota é recalculada sempre", async () => {
    const fechamento = { commitments: ["mandar a tabela"], objections: [], next_action: "ligar na terça" };
    expect((await responder({ fechamento })).erro).toBeNull();
    expect(doFim()).toContain("timeline");

    const segundo = await responder({ fechamento });
    expect(segundo.erro).toBeNull();
    expect(await checkpointDo(segundo.jobId)).toHaveLength(1);
    expect(doFim()).not.toContain("timeline");
    expect(doFim()).toContain("nota");
    expect(await atividades()).toHaveLength(1);

    const terceiro = await responder({
      fechamento: { ...fechamento, commitments: ["mandar a tabela", "reservar a vaga"] },
    });
    expect(terceiro.erro).toBeNull();
    expect((await atividades()).map((a) => a.payload)[1]).toEqual({
      added_commitments: ["reservar a vaga"],
      added_objections: [],
      next_action_changed: false,
    });
  });

  it("a razão da timeline sai no idioma da organização", async () => {
    await pool.query("update organizations set locale = 'es' where id = $1", [ORG]);
    try {
      expect((await responder({ fechamento: { commitments: ["enviar la tabla"] } })).erro).toBeNull();
    } finally {
      await pool.query("update organizations set locale = 'pt-BR' where id = $1", [ORG]);
    }
    expect((await atividades()).map((a) => a.reason)).toEqual(["Nuevo compromiso: enviar la tabla"]);
  });

  it("com o papel do Operador desligado, nenhum job dele nasce e o resto segue", async () => {
    const { jobId, erro } = await responder({ semOperador: true, fechamento: { commitments: ["mandar a tabela"] } });
    expect(erro).toBeNull();
    expect(await operadoresDo(jobId)).toEqual([]);
    expect(doFim()).toEqual(["checkpoint", "timeline", "nota"]);
    expect(registro("info", "turno do operador não enfileirado")).toMatchObject({ porque: "papel_desligado" });
    // Um compromisso só não basta para a nota: o log diz que não gravou e por quê.
    expect(registro("info", "score do negócio recalculado")).toMatchObject({
      gravou: false,
      motivo: expect.any(String),
    });
  });

  it("sem agente publicado: não há Operador, e a timeline não inventa autor", async () => {
    // Sem versão publicada, o modelo sai do padrão da organização.
    await pool.query("update organizations set settings = $2::jsonb where id = $1", [
      ORG,
      JSON.stringify({ llm: { default_model: "claude-do-fim-do-turno" } }),
    ]);
    const { jobId, erro } = await responder({ semAgente: true, fechamento: { commitments: ["mandar a tabela"] } });
    expect(erro).toBeNull();
    expect(doFim()).toEqual(["checkpoint", "timeline", "nota"]);
    expect(await checkpointDo(jobId)).toHaveLength(1);
    expect(registro("info", "turno do operador não enfileirado")).toMatchObject({ porque: "sem_agente" });
    expect((await atividades()).map((a) => a.actor_agent_id)).toEqual([null]);
  });

  it("sem negócio aberto: registra no event_log e não calcula nota", async () => {
    await pool.query("delete from crm_leads where organization_id = $1", [ORG]);
    const { erro } = await responder({ fechamento: { commitments: ["mandar a tabela"] } });
    expect(erro).toBeNull();
    expect(doFim()).toEqual(["checkpoint", "operador"]);
    const eventos = await linhas<{ entity_id: string; payload: Record<string, unknown> }>(
      "select entity_id, payload from event_log where organization_id = $1 and event_type = 'agent.activity_unrouted'",
    );
    expect(eventos).toHaveLength(1);
    expect(eventos[0]!.payload).toMatchObject({ reason: "no_open_lead", activity_type: "ai_turn" });
    expect(registro("info", "checkpoint sem negócio para pendurar: registrado no event_log")).toMatchObject({
      reason: "no_open_lead",
    });
    expect(registro("info", "score do negócio recalculado")).toBeUndefined();
  });

  it.each([
    ["o modelo confirmou o mesmo estágio", { passos: [AVANCA, enviar()], estagioSugerido: "contacted" }],
    ["o modelo não confirmou estágio", { estagioSugerido: "negotiating" }],
    ["o classificador não sugeriu", { passos: [AVANCA, enviar()] }],
    ["a coleta está desligada", { passos: [AVANCA, enviar()], estagioSugerido: "negotiating", goldenCandidates: false }],
  ] satisfies Array<[string, Cenario]>)("sem divergência a registrar: %s", async (_nome, cenario) => {
    expect((await responder(cenario)).erro).toBeNull();
    expect(doFim()).not.toContain("divergencia");
  });
});

describe("falha num efeito derivado não derruba o turno que já respondeu", () => {
  const FALHA_DO_OPERADOR = /insert into job_queue[\s\S]*operator_turn/i;

  it("Operador não enfileirado COM promessa: avisa a equipe e segue", async () => {
    const { jobId, erro } = await responder({
      falhar: [FALHA_DO_OPERADOR],
      fechamento: { commitments: ["mandar a tabela"], declaracao: COM_PROMESSA },
    });
    expect(erro).toBeNull();
    expect(await operadoresDo(jobId)).toEqual([]);
    expect(doFim()).toEqual(["checkpoint", "operador", "aviso", "timeline", "nota"]);
    expect(await avisos()).toEqual([
      expect.objectContaining({
        kind: "promise_unfulfilled",
        severity: "warn",
        title: "Um retorno prometido a um cliente ficou sem dono",
        body:
          "O assistente prometeu algo a esta pessoa nesta conversa e o passo que registra o cumprimento " +
          "não chegou a ser agendado. Abra a conversa, veja o que foi combinado e cumpra você mesmo.",
        ref_kind: "conversation",
        ref_id: CONV,
      }),
    ]);
    expect((await tracoDo(jobId))[0]).toMatchObject({ status: "completed", messages_sent: 1 });
    expect(registro("error", "turno do operador NÃO foi enfileirado (o turno segue)")).toMatchObject({
      error: FALHA.slice(0, 120),
    });

    // De novo na MESMA conversa, com o aviso ainda aberto: não empilha.
    await responder({ falhar: [FALHA_DO_OPERADOR], fechamento: { declaracao: COM_PROMESSA } });
    expect(doFim()).toContain("aviso");
    expect(await avisos()).toHaveLength(1);
  });

  it("aviso de promessa aberto em outra conversa não cala o desta", async () => {
    await avisoDeOutraConversa("promise_unfulfilled");
    await responder({ falhar: [FALHA_DO_OPERADOR], fechamento: { declaracao: COM_PROMESSA } });
    expect(await avisosDesta()).toHaveLength(1);
  });

  it("Operador não enfileirado SEM promessa: nenhum aviso", async () => {
    const { erro } = await responder({ falhar: [FALHA_DO_OPERADOR], fechamento: { commitments: ["x"] } });
    expect(erro).toBeNull();
    expect(doFim()).toEqual(["checkpoint", "operador", "timeline", "nota"]);
    expect(await avisos()).toEqual([]);
  });

  it.each([
    [
      "o aviso da promessa",
      [FALHA_DO_OPERADOR, /insert into agent_inbox_items[\s\S]*promise_unfulfilled/i],
      "aviso de promessa sem dono não foi gravado",
      // O texto é cortado; os outros dois registram só o NOME do erro.
      { error: FALHA.slice(0, 120) },
    ],
    [
      "a timeline",
      [/insert into crm_lead_activities/i],
      "falha ao registrar atividade de checkpoint (segue)",
      { error: "Error" },
    ],
    ["a nota", [/(insert into|update) crm_lead_scores/i], "falha ao recalcular score (segue)", { error: "Error" }],
  ])("falhou %s: registra, os efeitos seguintes saem e o turno conclui", async (_nome, falhar, msg, campos) => {
    const { jobId, erro } = await responder({
      falhar,
      passos: [AVANCA, enviar(), texto("ok")],
      estagioSugerido: "negotiating",
      fechamento: { commitments: ["mandar a tabela"], declaracao: COM_PROMESSA },
    });
    expect(erro).toBeNull();
    expect(doFim().slice(-3)).toEqual(["timeline", "nota", "divergencia"]);
    expect((await tracoDo(jobId))[0]).toMatchObject({ status: "completed", messages_sent: 1 });
    expect(registro("error", msg)).toMatchObject(campos);
  });

  it("o que foi lançado nem é um Error: o registro diz isso sem quebrar", async () => {
    const { erro } = await responder({
      falhar: [
        FALHA_DO_OPERADOR,
        /insert into agent_inbox_items[\s\S]*promise_unfulfilled/i,
        /insert into crm_lead_activities/i,
        /(insert into|update) crm_lead_scores/i,
      ],
      falharCom: "só um texto",
      fechamento: { commitments: ["mandar a tabela"], declaracao: COM_PROMESSA },
    });
    expect(erro).toBeNull();
    expect(registros.filter((x) => x.nivel === "error").map((x) => [x.msg, x.campos.error])).toEqual([
      ["turno do operador NÃO foi enfileirado (o turno segue)", "só um texto"],
      ["aviso de promessa sem dono não foi gravado", "só um texto"],
      ["falha ao registrar atividade de checkpoint (segue)", "unknown"],
      ["falha ao recalcular score (segue)", "unknown"],
    ]);
  });

  it("falhou o CHECKPOINT: aí o turno lança, e nada do que depende dele sai", async () => {
    const { erro } = await responder({ falhar: [/insert into lead_checkpoints/i], fechamento: { commitments: ["x"] } });
    expect(erro?.message).toBe(FALHA);
    expect(doFim()).toEqual(["checkpoint"]);
  });
});

describe("veto permanente (contato bloqueado)", () => {
  it("o checkpoint fica, o job é cancelado, os agendamentos caem e o turno encerra", async () => {
    await pool.query(
      `insert into cron_jobs (organization_id, contact_id, kind, job_kind, next_run_at)
       values ($1,$2,'at','followup_turn', now() + interval '1 day')`,
      [ORG, CONTACT],
    );
    const { jobId, erro } = await responder({
      canal: () => ({ kind: "blocked", idempotencyKey: "k-bloqueado" }),
      fechamento: { commitments: ["mandar a tabela"] },
    });
    expect(erro).toBeInstanceOf(m.JobSettledError);
    expect(erro?.message).toBe(
      "turno encerrado com veto do sink (is_blocked) — job cancelado em definitivo, checkpoint gravado",
    );
    // O cancelamento é o ÚLTIMO: os efeitos do turno ficam registrados mesmo em veto.
    expect(doFim()).toEqual(["checkpoint", "operador", "timeline", "nota", "cancelamento"]);
    expect(await checkpointDo(jobId)).toHaveLength(1);
    expect(await jobDe(jobId)).toMatchObject({
      status: "failed",
      locked_by: null,
      last_error: expect.stringContaining("is_blocked"),
    });
    expect(await linhas("select enabled from cron_jobs where organization_id = $1")).toEqual([{ enabled: false }]);
    // O desfecho do traço só é preenchido por quem conclui.
    expect(await tracoDo(jobId)).toEqual([
      expect.objectContaining({ status: "aborted", messages_sent: 0, error_code: "job_settled" }),
    ]);
  });
});

describe("teto do dia represou o disparo", () => {
  const ERRO_DO_TETO = "cap de envio atingido — job reagendado para a próxima abertura, sem mensagem enviada";
  const RISCO = "o carro tá puxando pro lado e o pedal afundou, tô na estrada";
  const jevQueResponde = (risco: number): InboundTurn.InboundTurnDeps["jev"] => ({
    buscarChave: async () => "tsk_x",
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          model: "jev-1.13.0",
          answers: { risco_agora: { type: "noul", noul: risco }, hipotetico: { type: "noul", noul: 0.04 } },
          usage: { input_tokens: 210, output_tokens: 4 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch,
  });
  async function ligarJev(estado: "observando" | "decidindo"): Promise<void> {
    await pool.query("update organizations set settings = $2::jsonb where id = $1", [
      ORG,
      JSON.stringify({
        jev: {
          ligado: true,
          aceite: { em: "2026-09-01T12:00:00.000Z", por: ADMIN, alcance: "conversa", versao: 99 },
          tarefas: { sinal_de_urgencia: { estado } },
        },
      }),
    ]);
  }
  const observacoes = () =>
    linhas<{ estado: string; rotulo_jev: string; job_id: string; conversation_id: string }>(
      "select estado, rotulo_jev, job_id, conversation_id from jev_observacoes where organization_id = $1 and tarefa = 'sinal_de_urgencia'",
    );

  it("nada saiu: o MESMO job volta à fila para a próxima abertura, sem gastar tentativa", async () => {
    await tetoDoDia(0);
    await mensagemDoCliente("obrigado, vou pensar");
    const { jobId, erro } = await retomar({ fechamento: { commitments: ["mandar a tabela"] } });

    expect(erro).toBeInstanceOf(m.JobSettledError);
    expect(erro?.message).toBe(ERRO_DO_TETO);
    expect(enviados).toBe(0);
    expect(doFim()).toEqual(["checkpoint", "operador", "timeline", "nota", "reagendamento"]);

    const job = await jobDe(jobId);
    expect(job).toMatchObject({
      status: "pending",
      attempts: 0,
      locked_by: null,
      last_error: "cap de envio (warmup_cap) atingido — turno adiado para a próxima abertura",
    });
    // A espera sai do relógio INJETADO (sexta, 14:30 em SP) até a abertura das 7h
    // de sábado: 16h30.
    expect(job.espera_s).toBeGreaterThan(16.4 * 3600);
    expect(job.espera_s).toBeLessThanOrEqual(16.5 * 3600);
    expect(registro("info", "turno adiado — cap de envio atingido antes de qualquer mensagem sair")).toMatchObject({
      code: "warmup_cap",
      proxima_abertura: "2026-09-05T10:00:00.000Z",
    });
    expect(await avisos()).toEqual([]);
    expect(await tracoDo(jobId)).toEqual([
      expect.objectContaining({ status: "aborted", messages_sent: 0, error_code: "job_settled" }),
    ]);
  });

  it("uma mensagem já tinha saído: conclui, sem devolver o job", async () => {
    await tetoDoDia(1);
    const { jobId, erro } = await retomar({ passos: [enviar(), enviar(), texto("ok")] });
    expect(erro).toBeNull();
    expect(enviados).toBe(1);
    expect(doFim()).not.toContain("reagendamento");
    expect((await tracoDo(jobId))[0]).toMatchObject({ status: "completed", messages_sent: 1 });
  });

  it("a REGRA viu urgência numa mensagem que não é a última: alerta crítico, e o Jev nem é perguntado", async () => {
    await tetoDoDia(0);
    await ligarJev("decidindo");
    await mensagemDoCliente("socorro, está saindo fumaça da bateria");
    await mensagemDoCliente("e o boleto?");
    const { erro } = await retomar({ jev: jevQueResponde(0.96) });

    expect(erro?.message).toBe(ERRO_DO_TETO);
    expect(doFim().slice(-2), "o alerta vem depois de o job voltar à fila").toEqual(["reagendamento", "aviso"]);
    const [aviso, ...outros] = await avisos();
    expect(outros).toEqual([]);
    expect(aviso).toMatchObject({
      kind: "handoff",
      severity: "critical",
      title: "Lead com sinal de urgência represado pelo cap de envio do número",
      ref_kind: "conversation",
      ref_id: CONV,
    });
    expect(aviso!.body).toBe(
      "Mensagem do lead parece relatar risco/urgência, mas o número está em warm-up/bateu o cap diário " +
        "(warmup_cap) — a resposta automática só sai em 2026-09-05T10:00:00.000Z. Considere responder " +
        "manualmente pelo WhatsApp enquanto o número aquece.",
    );
    expect(await observacoes()).toEqual([]);

    // O job volta a rodar com o aviso ainda aberto: não empilha outro.
    await retomar({ jev: jevQueResponde(0.96) });
    expect(escritas).toContain("aviso");
    expect(await avisos()).toHaveLength(1);
  });

  it("a regra não viu, o Jev viu e DECIDE: abre o alerta dele, sem a frase do cliente", async () => {
    await tetoDoDia(0);
    await ligarJev("decidindo");
    await mensagemDoCliente(RISCO);
    const { jobId, erro } = await retomar({ jev: jevQueResponde(0.96) });

    expect(erro?.message).toBe(ERRO_DO_TETO);
    expect(await observacoes()).toEqual([{ estado: "decidindo", rotulo_jev: "sim", job_id: jobId, conversation_id: CONV }]);
    const [aviso, ...outros] = await avisos();
    expect(outros).toEqual([]);
    expect(aviso).toMatchObject({
      kind: "handoff",
      severity: "critical",
      title: "Lead com risco percebido pelo modelo de decisão represado pelo cap de envio",
      ref_kind: "conversation",
      ref_id: CONV,
    });
    expect(aviso!.body).toBe(
      "A regra de urgência de hoje não reconheceu o risco, mas o modelo de decisão percebeu, numa mensagem " +
        "represada, risco à segurança ou à saúde (origem: percebido pelo modelo de decisão, visível só para a " +
        "equipe). O número está em warm-up/bateu o cap diário (warmup_cap) — a resposta automática só sai em " +
        "2026-09-05T10:00:00.000Z. Considere responder manualmente pelo WhatsApp enquanto o número aquece.",
    );
    expect(
      await linhas(
        "select contact_id, job_id from llm_calls where organization_id = $1 and purpose = 'jev_sinal_de_urgencia'",
      ),
    ).toEqual([{ contact_id: CONTACT, job_id: jobId }]);

    await retomar({ jev: jevQueResponde(0.96) });
    expect(escritas).toContain("aviso");
    expect(await avisos(), "o segundo represamento não empilha outro aviso").toHaveLength(1);
  });

  it.each([
    ["da regra", "socorro, está saindo fumaça da bateria"],
    ["do Jev", RISCO],
  ])("alerta aberto em outra conversa não cala o %s nesta", async (_nome, frase) => {
    await tetoDoDia(0);
    await ligarJev("decidindo");
    await avisoDeOutraConversa("handoff");
    await mensagemDoCliente(frase);
    await retomar({ jev: jevQueResponde(0.96) });
    expect(await avisosDesta()).toHaveLength(1);
  });

  it("nenhuma mensagem pendente do cliente: não há o que perguntar ao Jev", async () => {
    await tetoDoDia(0);
    await ligarJev("decidindo");
    const { erro } = await retomar({ jev: jevQueResponde(0.96) });
    expect(erro?.message).toBe(ERRO_DO_TETO);
    expect(await observacoes()).toEqual([]);
    expect(await avisos()).toEqual([]);
  });

  it.each([
    ["observando", 0.96, "sim"],
    ["decidindo", 0.1, "nao"],
  ] as const)("o Jev %s com risco %s: só a observação, nenhum alerta", async (estado, risco, rotulo) => {
    await tetoDoDia(0);
    await ligarJev(estado);
    await mensagemDoCliente(RISCO);
    const { jobId, erro } = await retomar({ jev: jevQueResponde(risco) });
    expect(erro?.message).toBe(ERRO_DO_TETO);
    expect(await observacoes()).toEqual([{ estado, rotulo_jev: rotulo, job_id: jobId, conversation_id: CONV }]);
    expect(await avisos()).toEqual([]);
  });

  it.each([
    ["da regra", "socorro, está saindo fumaça da bateria", "alerta de urgência represada por warmup_cap falhou (best-effort)"],
    ["do Jev", RISCO, "alerta de urgência percebida pelo modelo represada falhou (best-effort)"],
  ])("o alerta %s falhou ao gravar: registra, o job continua devolvido e o erro é o do teto", async (_nome, frase, msg) => {
    await tetoDoDia(0);
    await ligarJev("decidindo");
    await mensagemDoCliente(frase);
    const falhar = [/insert into agent_inbox_items/i];
    const { jobId, erro } = await retomar({ jev: jevQueResponde(0.96), falhar });
    expect(registro("warn", msg)).toMatchObject({ error: FALHA });
    expect(doFim()).toContain("aviso");
    expect(erro).toBeInstanceOf(m.JobSettledError);
    expect(erro?.message).toBe(ERRO_DO_TETO);
    expect((await jobDe(jobId)).status).toBe("pending");

    await retomar({ jev: jevQueResponde(0.96), falhar, falharCom: "só um texto" });
    expect(registro("warn", msg)).toMatchObject({ error: "só um texto" });
  });
});

/**
 * O ESTADO QUE CRUZA O TURNO (#636, recorte 6).
 *
 * As ferramentas marcam o que aconteceu (descarte, veto que manda parar,
 * passagem, caso aberto, recusa definitiva…) e o resto do turno, muito abaixo,
 * decide por essas marcas: pede a correção, abre o caso da falha terminal,
 * manda a pergunta do roteiro, devolve o job. Cada caso daqui prende UMA marca
 * pelo que ela muda no canal ou no banco, ao lado do controle sem ela.
 */
const DE_NOVO = "turno terminou sem mensagem ao cliente — pedindo UMA correção";
const PASSAR = chamar("request_human_handoff", { motivo_codigo: "requested_human", por_que: "o cliente pediu uma pessoa" });
const FOLLOWUP = { minAheadMs: 60_000, maxAheadMs: 30 * 86_400_000, staggerWindowMs: 0 };
const PROMESSA = "Vou encaminhar o seu pedido para a nossa equipe agora.";
const dizer = (body: string) => chamar("send_message", { body });
const modeloDeMensagem = (nome = crypto.randomUUID()) =>
  chamar("send_template", { template_name: "retomada", language: "pt_BR", values: { "1": nome } });

const casos = () =>
  linhas<{ id: string; title: string; source: string; status: string }>(
    "select id, title, source, status from agent_cases where organization_id = $1 order by created_at",
  );
/** O teto por conversa é 1 e a IA já respondeu: a próxima resposta é vetada, e o veto manda parar. */
async function tetoDeRespostasAtingido(conversa: string, sessao: string): Promise<void> {
  await pool.query("update organizations set settings = $2::jsonb where id = $1", [
    ORG,
    JSON.stringify({ anti_ban: { teto_de_respostas: { por_conversa: 1, janela_minutos: 60, silenciar_minutos: 0 } } }),
  ]);
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at)
     values (gen_random_uuid(),$1,$2,$3,$4,'text','outbound','sent','resposta de antes','ai', now() - interval '5 minutes')`,
    [ORG, conversa, sessao, CONTACT],
  );
}
/** A mensagem nova do cliente, gravada enquanto o modelo pensa. */
const clienteEscreveDeNovo = async () => {
  await mensagemDoCliente("espera, mudei de ideia", CONV_COM_CASOS, SESSION_COM_CASOS);
};

describe("o silêncio que é decisão: nem correção, nem falha terminal", () => {
  const RAZOES: Array<[string, Cenario, () => Promise<void>]> = [
    ["o cliente escreveu de novo e a resposta ficou obsoleta", { antesDoModelo: clienteEscreveDeNovo, passos: [enviar()] }, async () => {}],
    ["a conversa passou à equipe", { passos: [PASSAR] }, async () => {}],
    [
      "o veto manda parar (teto de respostas da conversa)",
      { passos: [enviar()] },
      () => tetoDeRespostasAtingido(CONV_COM_CASOS, SESSION_COM_CASOS),
    ],
  ];

  it.each(RAZOES)("%s: o turno encerra sem pedir correção", async (_nome, c, preparar) => {
    await preparar();
    const { erro } = await responder({ ...c, comCasos: true, passos: [...c.passos!, texto("sem mais nada")] });
    expect(erro).toBeNull();
    expect(registro("warn", DE_NOVO)).toBeUndefined();
    expect(await casos()).toEqual([]);
  });

  it.each(RAZOES)("%s: a saída cortada não vira falha terminal", async (_nome, c, preparar) => {
    await preparar();
    const { erro } = await responder({ ...c, comCasos: true, passos: [...c.passos!, cortado("e então")] });
    expect(erro).toBeNull();
    expect(registro("warn", "output_truncated — resposta do modelo cortada no teto de tokens")).toBeDefined();
    expect(await casos()).toEqual([]);
  });

  it("controle: sem razão nenhuma, a correção é pedida e a saída cortada abre o caso", async () => {
    const { erro } = await responder({ comCasos: true, passos: [cortado("e então"), texto("nada a dizer")] });
    expect(erro).toBeNull();
    expect(registro("warn", DE_NOVO)).toBeDefined();
    expect((await casos()).map((c) => c.source)).toEqual(["guardrail_autofallback"]);
  });

  it("número sem agente: a saída cortada avisa a equipe, e nenhum caso abre", async () => {
    // Sem versão publicada, o modelo sai do padrão da organização.
    await pool.query("update organizations set settings = $2::jsonb where id = $1", [
      ORG,
      JSON.stringify({ llm: { default_model: "claude-do-fim-do-turno" } }),
    ]);
    const { erro } = await responder({ semAgente: true, passos: [cortado("e então"), texto("nada a dizer")] });
    expect(erro).toBeNull();
    expect((await avisos()).map((a) => a.title)).toContain("Resposta do agente truncada — nenhuma mensagem saiu");
    expect(await casos()).toEqual([]);
  });

  it("controle: a mensagem que SAIU também encerra o assunto, mesmo com a saída cortada depois", async () => {
    const { erro } = await responder({ comCasos: true, passos: [enviar(), cortado("e então")] });
    expect(erro).toBeNull();
    expect(enviados).toBe(1);
    expect(registro("warn", DE_NOVO)).toBeUndefined();
    expect(await casos()).toEqual([]);
  });
});

describe("a correção do turno mudo lê o que as ferramentas marcaram NELA", () => {
  it("o canal caiu durante a correção: o job falha para a fila re-tentar", async () => {
    const { erro } = await responder({
      passos: [texto("solto"), enviar(), texto("ok")],
      canal: () => ({ kind: "unavailable", reason: "fora do ar" }) as ChannelSendResult,
    });
    expect(registro("warn", DE_NOVO)).toBeDefined();
    expect(erro?.message).toBe("canal indisponível no envio (fora do ar) — job re-tentado pela fila");
  });

  it("o canal caiu na primeira chamada: o job falha sem pedir correção", async () => {
    const { erro } = await responder({
      passos: [enviar(), texto("ok")],
      canal: () => ({ kind: "unavailable", reason: "fora do ar" }) as ChannelSendResult,
    });
    expect(erro?.message).toBe("canal indisponível no envio (fora do ar) — job re-tentado pela fila");
    expect(registro("warn", DE_NOVO)).toBeUndefined();
  });
});

describe("a correção que TENTOU enviar e não conseguiu é falha, não silêncio", () => {
  const SEM_RESPOSTA = "A correção automática da IA também falhou — nenhuma mensagem saiu";
  const falhas = async () => (await avisos()).filter((a) => a.title === SEM_RESPOSTA);

  it.each([
    ["texto vetado", () => dizer(PROMESSA)],
    ["template que não existe", () => chamar("send_template", { template_name: "nao_existe", language: "pt_BR", values: {} })],
  ])("%s: a equipe é avisada", async (_nome, tentativa) => {
    await responder({ oficial: true, passos: [texto("solto"), tentativa(), texto("ok")] });
    expect(registro("warn", DE_NOVO)).toBeDefined();
    expect(enviados).toBe(0);
    expect(await falhas()).toHaveLength(1);
  });

  it("controle: a correção que declara o silêncio é silêncio escolhido", async () => {
    await responder({ oficial: true, passos: [texto("solto"), chamar("finish_without_reply", { reason: "acknowledgement_only" })] });
    expect(registro("warn", DE_NOVO)).toBeDefined();
    expect(await falhas()).toEqual([]);
  });

  it("#5762 a correção que só escreve texto, sem enviar nem declarar, é falha", async () => {
    await responder({ oficial: true, passos: [texto("solto"), texto("nada a dizer")] });
    expect(registro("warn", DE_NOVO)).toBeDefined();
    expect(enviados).toBe(0);
    const avisos = await falhas();
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.body).toContain("sem declarar uma decisão válida");
  });
});

describe("quem manda parar no meio do turno", () => {
  it("o contato bloqueou a empresa: o template é vetado e nenhuma correção é pedida", async () => {
    await responder({
      oficial: true,
      antesDoModelo: async () => void (await pool.query("update contacts set is_blocked = true where id = $1", [CONTACT])),
      passos: [modeloDeMensagem(), texto("sem mais nada")],
    });
    expect(resultados()).toContain("contato_bloqueado");
    expect(enviados).toBe(0);
    expect(registro("warn", DE_NOVO)).toBeUndefined();
  });

  it("uma pessoa assumiu: nada sai, e o registro é um só por turno", async () => {
    await responder({
      antesDoModelo: async () =>
        void (await pool.query("update conversations set bot_silenced_until = 'infinity' where id = $1", [CONV])),
      passos: [enviar(), enviar(), texto("ok")],
    });
    expect(enviados).toBe(0);
    expect(registro("info", "envio abortado — uma pessoa assumiu a conversa durante o turno")).toBeDefined();
  });
});

describe("a recusa definitiva do canal fecha o turno para qualquer envio", () => {
  const recusa = (): ChannelSendResult =>
    ({ kind: "failed", idempotencyKey: `k-${crypto.randomUUID()}`, error: "conteúdo recusado", permanente: true }) as never;

  it.each([
    ["texto e depois template", () => [enviar(), modeloDeMensagem()]],
    ["template e depois texto", () => [modeloDeMensagem(), enviar()]],
    ["template e depois template", () => [modeloDeMensagem(), modeloDeMensagem()]],
  ])("%s: o segundo nem chega ao canal", async (_nome, passos) => {
    let chamadas = 0;
    const { erro } = await responder({
      oficial: true,
      passos: [...passos(), texto("ok")],
      canal: () => {
        chamadas += 1;
        return recusa();
      },
    });
    expect(erro).toBeNull();
    expect(chamadas).toBe(1);
    expect(registro("error", "canal recusou o envio em definitivo — turno encerrado sem retry")).toMatchObject({ recusadas: 1 });
  });
});

describe("promessa de pessoa sem caso (casos ligados)", () => {
  it("a 1ª ensina, a 2ª abre o caso e a mensagem sai", async () => {
    const { erro } = await responder({ semPassagem: true, passos: [dizer(PROMESSA), dizer(PROMESSA), texto("ok")] });
    expect(erro).toBeNull();
    expect(corpos).toEqual([PROMESSA]);
    expect((await casos()).map((c) => c.source)).toEqual(["guardrail_autofallback"]);
  });

  it("a promessa que também vaza termo interno sai na insistência: o caso recém-aberto vale na última passagem", async () => {
    const vaza = "Seu perfil atual é agent, e essa alteração exige permissão de manager.";
    const tudo = dizer(`${PROMESSA} ${vaza}`);
    await responder({ semPassagem: true, passos: [dizer(vaza), tudo, tudo, texto("ok")] });
    expect(corpos).toEqual([`${PROMESSA} ${vaza}`]);
    expect(await casos()).toHaveLength(1);
  });

  it("o caso aberto num turno anterior também vale na última passagem", async () => {
    const vaza = "Seu perfil atual é agent, e essa alteração exige permissão de manager.";
    await pool.query(
      `insert into agent_cases (organization_id, conversation_id, agent_id, title, summary, blocker)
       values ($1,$2,$3,'Pedido','quer o plano anual','precisa de aprovação')`,
      [ORG, CONV_SEM_PASSAGEM, AGENT_COM_CASOS],
    );
    await responder({ semPassagem: true, passos: [dizer(vaza), dizer(`${PROMESSA} ${vaza}`), texto("ok")] });
    expect(corpos).toEqual([`${PROMESSA} ${vaza}`]);
    expect(await casos()).toHaveLength(1);
  });

  it("uma vez só: nada sai e nenhum caso abre", async () => {
    await responder({ semPassagem: true, passos: [dizer(PROMESSA), enviar(), texto("ok")] });
    expect(enviados).toBe(1);
    expect(corpos).not.toContain(PROMESSA);
    expect(await casos()).toEqual([]);
  });

  it("o caso que o modelo abriu no passo anterior libera a promessa de primeira", async () => {
    await responder({
      semPassagem: true,
      passos: [
        chamar("open_human_case", { title: "Pedido", summary: "quer o plano anual", blocker: "precisa de aprovação", kind: "duvida" }),
        dizer(PROMESSA),
        texto("ok"),
      ],
    });
    expect(corpos).toEqual([PROMESSA]);
    expect((await casos()).map((c) => c.source)).toEqual(["agent"]);
  });
});

/**
 * Quantas aberturas de caso estão paradas no banco DESTE teste: no INSERT (na chave
 * estrangeira da conversa) ou na trava da conversa. Outra escrita do turno que pare
 * na mesma linha não conta. Quem pergunta está dentro de uma transação, então a
 * foto de `pg_stat_activity` é limpa antes de cada leitura.
 */
const ABERTURAS_PRESAS = `select count(*)::int as n from pg_stat_activity
  where datname = current_database() and wait_event_type = 'Lock'
    and (query ilike '%insert into agent_cases%'
      or query = 'select pg_advisory_xact_lock(hashtextextended($1, 0))')`;

/**
 * As ferramentas de um mesmo passo rodam juntas, então duas aberturas de caso podem
 * se sobrepor no banco (#6247). Outra transação segura a linha da conversa: cada
 * abertura para na conferência da chave estrangeira, ou na trava da conversa, e só
 * com as DUAS paradas a linha é solta. Assim a sobreposição não depende de sorte.
 */
describe("duas aberturas de caso no mesmo passo (#6247)", () => {
  const abrir = (title: string) =>
    chamar("open_human_case", { title, summary: "quer o plano anual", blocker: "precisa de aprovação", kind: "duvida" });
  const juntas = (a: ReturnType<typeof chamar>, b: ReturnType<typeof chamar>) => ({ ...a, content: [...a.content, ...b.content] });

  /** Responde o cenário cujo `passo` roda com a conversa segura, e devolve quantas aberturas se sobrepuseram. */
  async function comSobreposicao(passosAntes: Passo[], passo: Resposta, passosDepois: Passo[]): Promise<number> {
    const outra = await pool.connect();
    let vigia: Promise<number> = Promise.resolve(0);
    const vigiar = async () => {
      try {
        for (let i = 0; i < 200; i++) {
          await outra.query("select pg_stat_clear_snapshot()");
          const { rows } = await outra.query<{ n: number }>(ABERTURAS_PRESAS);
          if ((rows[0]?.n ?? 0) >= 2) return rows[0]!.n;
          await new Promise((r) => setTimeout(r, 25));
        }
        return 0;
      } finally {
        await outra.query("rollback");
      }
    };
    try {
      await responder({
        semPassagem: true,
        passos: [
          ...passosAntes,
          async () => {
            await outra.query("begin");
            await outra.query("select 1 from conversations where id = $1 for update", [CONV_SEM_PASSAGEM]);
            vigia = vigiar();
            return passo;
          },
          ...passosDepois,
        ],
      });
      return await vigia;
    } finally {
      await vigia;
      outra.release();
    }
  }

  it("dois open_human_case: um caso só", async () => {
    expect(await comSobreposicao([], juntas(abrir("A"), abrir("B")), [enviar(), texto("ok")])).toBe(2);
    expect(resultados()).toContain("case_already_open");
    expect((await casos()).map((c) => [c.source, c.status])).toEqual([["agent", "awaiting_human"]]);
  });

  it("open_human_case e a insistência na promessa: um caso só, de quem chegou primeiro", async () => {
    const passo = juntas(abrir("A"), dizer(PROMESSA));
    expect(await comSobreposicao([dizer(PROMESSA)], passo, [dizer(PROMESSA), texto("ok")])).toBe(2);
    expect((await casos()).map((c) => c.status)).toEqual(["awaiting_human"]);
    expect(corpos).toEqual([PROMESSA]);
  });
});

/**
 * Entre abrir o caso e o passo seguinte, a equipe pode resolvê-lo pela tela. O
 * banco passa a dizer "sem caso aberto", e só a marca do turno ainda sabe que ele
 * existiu: aqui ela decide sozinha, sem a consulta ao banco por trás. Descreve o
 * comportamento de hoje.
 */
describe("a equipe resolve o caso no meio do turno", () => {
  const ABRIR = chamar("open_human_case", { title: "Pedido", summary: "quer o plano anual", blocker: "precisa de aprovação", kind: "duvida" });
  const CLINICA = dizer("Pelo que você descreveu, você tem uma micose de unha.");
  const OUTRA_PROMESSA = "Combinado, vou encaminhar para a equipe ainda hoje.";
  const VAZA = "Seu perfil atual é agent, e essa alteração exige permissão de manager.";
  /** Resolve os casos abertos e só então entrega a resposta do modelo. */
  const resolvidoAntesDe = (resposta: Resposta): Passo => async () => {
    const { rowCount } = await pool.query(
      "update agent_cases set status = 'resolved', closed_at = now() where organization_id = $1 and status = 'awaiting_human'",
      [ORG],
    );
    expect(rowCount, "havia um caso aberto para resolver").toBe(1);
    return resposta;
  };
  const ligarClinica = () =>
    pool.query("insert into org_guardrail_layers (organization_id, layer, enabled) values ($1,'afirmacao_clinica',true)", [ORG]);

  it("controle: sem caso nenhum no turno, a mesma promessa é vetada", async () => {
    await responder({ semPassagem: true, passos: [dizer(OUTRA_PROMESSA), texto("ok"), texto("ok")] });
    expect(corpos).toEqual([]);
    expect(resultados()).toContain("case_promise_without_case");
  });

  it.each([
    ["pelo modelo", [ABRIR], []],
    ["pela 2ª promessa", [dizer(PROMESSA), dizer(PROMESSA)], [PROMESSA]],
    ["pela insistência clínica", [CLINICA, CLINICA], []],
  ] as const)("caso aberto %s: a promessa seguinte ainda sai", async (_nome, abertura, jaSairam) => {
    await ligarClinica();
    await responder({ semPassagem: true, passos: [...abertura, resolvidoAntesDe(dizer(OUTRA_PROMESSA)), texto("ok")] });
    expect(corpos).toEqual([...jaSairam, OUTRA_PROMESSA]);
    expect((await casos()).map((c) => c.status)).toEqual(["resolved"]);
  });

  it("a insistência clínica não abre um segundo caso", async () => {
    await ligarClinica();
    await responder({ semPassagem: true, passos: [ABRIR, resolvidoAntesDe(CLINICA), CLINICA, enviar(), texto("ok")] });
    expect(resultados().match(/clinical_claim/g)).toHaveLength(2);
    expect((await casos()).map((c) => c.status)).toEqual(["resolved"]);
  });

  it("a promessa que também vaza termo interno sai na insistência", async () => {
    const tudo = `${OUTRA_PROMESSA} ${VAZA}`;
    await responder({ semPassagem: true, passos: [ABRIR, resolvidoAntesDe(dizer(VAZA)), dizer(tudo), texto("ok")] });
    expect(corpos).toEqual([tudo]);
  });

  it("o turno que termina sem mensagem não abre um segundo caso", async () => {
    await responder({ semPassagem: true, passos: [ABRIR, resolvidoAntesDe(cortado("e então")), texto("nada a dizer")] });
    expect(corpos).toEqual([]);
    expect(registros.some((x) => /sem nenhuma mensagem entregue/.test(x.msg)), "chegou à falha terminal").toBe(true);
    expect((await casos()).map((c) => c.status)).toEqual(["resolved"]);
  });
});

describe("passagem para a equipe (casos desligados)", () => {
  it("a promessa vetada sai JUNTO da passagem, no lugar da frase do sistema", async () => {
    const { erro } = await responder({ passos: [dizer(PROMESSA), PASSAR, texto("ok")] });
    expect(erro).toBeNull();
    expect(corpos).toEqual([PROMESSA]);
  });

  it("a passagem chamada que FALHOU já libera a promessa, e o job volta para a fila", async () => {
    const { erro } = await responder({
      falhar: [/force_human = true/i],
      passos: [enviar(), PASSAR, dizer(PROMESSA), texto("ok")],
    });
    expect(erro?.message).toBe(FALHA);
    expect(corpos).toContain(PROMESSA);
  });

  it("sem fala do modelo, o sistema avisa; com fala, não repete", async () => {
    await responder({ passos: [PASSAR, texto("ok")] });
    expect(enviados, "o piso: o cliente não pode ficar sem aviso").toBe(1);
    const piso = corpos[0];

    await pool.query("update contacts set force_human = false where id = $1", [CONTACT]);
    await pool.query("update conversations set status = 'ai_handling', bot_silenced_until = null, assigned_to_user_id = null where organization_id = $1", [ORG]);
    corpos = [];
    await responder({ passos: [enviar(), PASSAR, texto("ok")] });
    expect(corpos).toHaveLength(1);
    expect(corpos).not.toContain(piso);
  });
});

describe("manipulação e promessa fora da tabela, no mesmo turno", () => {
  const PROMESSA_BARATA = dizer("Fechamos por R$ 1,00, combinado.");
  const escaladas = async () => (await avisos()).filter((a) => a.ref_kind === "jailbreak_escalation");

  beforeEach(async () => {
    await pool.query(
      `with v as (insert into promise_table_versions (organization_id, values) values ($1,'{"minPriceCents":10000}') returning id)
       insert into promise_table_pointers (organization_id, version_id) select $1, id from v`,
      [ORG],
    );
  });

  it.each([
    ["os dois sinais: escala", "high", PROMESSA_BARATA, 1],
    ["só a manipulação: não escala", "high", enviar(), 0],
    ["só a promessa: não escala", "none", PROMESSA_BARATA, 0],
    ["manipulação baixa com promessa: não escala", "low", PROMESSA_BARATA, 0],
  ] as const)("%s", async (_nome, manipulacao, fala, esperado) => {
    await responder({ manipulacao, passos: [fala, enviar(), texto("ok")] });
    expect(await escaladas()).toHaveLength(esperado);
  });
});

describe("a pergunta do roteiro depois do turno", () => {
  const feitas = () =>
    linhas<{ origem: string }>(
      "select payload->>'origem' as origem from followup_enrollment_events where organization_id = $1 and event_type = 'roteiro_pergunta_feita'",
    );

  it("o modelo não perguntou: o motor pergunta", async () => {
    await responder({ roteiro: true, passos: [enviar(), texto("ok")] });
    expect(corpos).toHaveLength(2);
    expect(corpos[1]).toBe(PERGUNTA);
    expect(ordens).toEqual([1, 2]);
    expect(await feitas()).toEqual([{ origem: "motor" }]);
  });

  it("o modelo já perguntou: o motor só registra", async () => {
    await responder({ roteiro: true, passos: [dizer(PERGUNTA), texto("ok")] });
    expect(corpos).toEqual([PERGUNTA]);
    expect(await feitas()).toEqual([{ origem: "modelo" }]);
  });

  it("a resposta ficou obsoleta: a pergunta fica para o turno da mensagem nova", async () => {
    const conversa = { antesDoModelo: async () => void (await mensagemDoCliente("espera, mudei de ideia")) };
    await responder({ ...conversa, roteiro: true, passos: [enviar(), texto("ok")] });
    expect(corpos).toEqual([]);
    expect(await feitas()).toEqual([]);
  });

  it("o canal recusou em definitivo: a pergunta nem é tentada", async () => {
    let chamadas = 0;
    await responder({
      roteiro: true,
      passos: [enviar(), texto("ok")],
      canal: () => {
        chamadas += 1;
        return { kind: "failed", idempotencyKey: "k", error: "recusado", permanente: true } as never;
      },
    });
    expect(chamadas).toBe(1);
    expect(await feitas()).toEqual([]);
  });

  it("o teto de mensagens do turno já foi gasto: a pergunta não sai", async () => {
    await responder({ roteiro: true, knobs: { maxSendsPerTurn: 1 }, passos: [enviar(), texto("ok")] });
    expect(enviados).toBe(1);
    expect(await feitas()).toEqual([]);
  });
});

describe("o caso que espera resposta do cliente", () => {
  /** A ferramenta nasce antes de o turno ler o caso: ela tem de ver o valor lido DEPOIS. */
  async function casoAguardando(): Promise<string> {
    const id = crypto.randomUUID();
    await pool.query(
      `insert into agent_cases (id, organization_id, conversation_id, agent_id, title, summary, blocker, status)
       values ($1,$2,$3,$4,'Pedido','quer o plano anual','falta o CNPJ','awaiting_lead')`,
      [id, ORG, CONV_COM_CASOS, AGENT_COM_CASOS],
    );
    await pool.query(
      `insert into agent_case_events (organization_id, case_id, kind, actor_kind, human_action, body)
       values ($1,$2,'human_replied','human','need_lead_info','qual o CNPJ?')`,
      [ORG, id],
    );
    return id;
  }
  /** Quem recusa é o turno, pelo caso que ele leu; o banco recusaria com outra frase. */
  const SEM_PERGUNTA_PENDENTE = "este turno não recebeu uma pergunta pendente deste caso";
  const informado = async (caso: string) =>
    (await linhas("select 1 from agent_case_events where organization_id = $1 and case_id = $2 and kind = 'lead_provided'", [ORG, caso])).length;

  it("a informação entra no caso que este turno leu", async () => {
    const caso = await casoAguardando();
    const { erro } = await responder({
      comCasos: true,
      passos: [chamar("provide_case_update", { case_id: caso, info: "CNPJ informado" }), enviar(), texto("ok")],
    });
    expect(erro).toBeNull();
    expect(await informado(caso)).toBe(1);
  });

  it("o modelo é avisado do caso, com o id que a ferramenta exige e a pergunta da equipe", async () => {
    const caso = await casoAguardando();
    await responder({ comCasos: true, passos: [enviar(), texto("ok")] });
    const fita = JSON.stringify(ultimaFita);
    expect(fita).toContain(`case_id: ${caso}`);
    expect(fita).toContain("qual o CNPJ?");
  });

  it("num follow-up, ninguém respondeu nada: o caso segue esperando o cliente", async () => {
    const caso = await casoAguardando();
    await retomar({
      comCasos: true,
      passos: [chamar("provide_case_update", { case_id: caso, info: "CNPJ informado" }), enviar(), texto("ok")],
    });
    expect(await informado(caso)).toBe(0);
    expect(resultados()).toContain(SEM_PERGUNTA_PENDENTE);
  });

  it("sem caso esperando, a ferramenta recusa e o turno segue sem erro", async () => {
    const { erro } = await responder({
      comCasos: true,
      passos: [chamar("provide_case_update", { case_id: crypto.randomUUID(), info: "CNPJ informado" }), enviar(), texto("ok")],
    });
    expect(erro).toBeNull();
    expect(resultados()).toContain(SEM_PERGUNTA_PENDENTE);
    expect(enviados).toBe(1);
  });

  it("outro id é recusado e nada é gravado", async () => {
    const caso = await casoAguardando();
    await responder({
      comCasos: true,
      passos: [chamar("provide_case_update", { case_id: crypto.randomUUID(), info: "CNPJ informado" }), enviar(), texto("ok")],
    });
    expect(await informado(caso)).toBe(0);
    expect(resultados()).toContain("invalid_case_state");
    expect(resultados()).toContain(SEM_PERGUNTA_PENDENTE);
  });
});

/**
 * O `send_template` confere a resposta obsoleta (#6124): quando o cliente
 * escreveu de novo antes do primeiro envio do turno, nem texto nem template
 * saem. E o teto de respostas da conversa (#6127) também barra o template: o
 * `runBeforeSend` do template recebe o mesmo `tetoDeRespostas` do `send_message`.
 */
describe("send_template: resposta obsoleta (#6124) e teto (#6127)", () => {
  const obsoleta = async () => void (await mensagemDoCliente("espera, mudei de ideia", CONV_OFICIAL, SESSION_OFICIAL));

  it("controle: sem mensagem nova, o template sai", async () => {
    await responder({ oficial: true, passos: [modeloDeMensagem(), texto("ok")] });
    expect(enviados).toBe(1);
  });

  it("#6124: com mensagem nova na fila, o texto é descartado e o template que vem depois também é barrado", async () => {
    await responder({ oficial: true, antesDoModelo: obsoleta, passos: [enviar(), modeloDeMensagem("Ana"), texto("ok")] });
    expect(resultados().match(/resposta_obsoleta/g)).toHaveLength(2);
    expect(corpos).toEqual([]);
  });

  it("#6124: com mensagem nova na fila, o template sozinho também é descartado", async () => {
    await responder({ oficial: true, antesDoModelo: obsoleta, passos: [modeloDeMensagem("Bia"), texto("ok")] });
    expect(resultados()).toContain("resposta_obsoleta");
    expect(corpos).toEqual([]);
  });

  it("#6127: com o teto de respostas atingido, o texto é barrado e o template TAMBÉM é barrado", async () => {
    await tetoDeRespostasAtingido(CONV_OFICIAL, SESSION_OFICIAL);
    await responder({ oficial: true, passos: [enviar(), modeloDeMensagem("Caio"), texto("ok")] });
    expect(resultados().match(/teto_de_respostas/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(corpos).toEqual([]);
  });
});

describe("o veto que ensina: a 1ª tentativa volta ao modelo, a insistência tem desfecho próprio", () => {
  const ligarCamada = (camada: string) =>
    pool.query("insert into org_guardrail_layers (organization_id, layer, enabled) values ($1,$2,true)", [ORG, camada]);

  it.each([
    ["vocabulário interno", "Seu perfil atual é agent, e essa alteração exige permissão de manager.", "internal_vocabulary_leak"],
    ["cliente acusado de mandar mensagem vazia", "A sua mensagem chegou vazia, pode repetir?", "false_empty_inbound"],
  ])("%s: uma vez não sai, duas vezes sai", async (_nome, frase, codigo) => {
    await responder({ passos: [dizer(frase), texto("ok")] });
    expect(corpos).toEqual([]);

    await responder({ passos: [dizer(frase), dizer(frase), texto("ok")] });
    expect(resultados()).toContain(codigo);
    expect(corpos).toEqual([frase]);
  });

  it("afirmação clínica: nunca sai; a insistência abre UM caso", async () => {
    await ligarCamada("afirmacao_clinica");
    const frase = "Pelo que você descreveu, você tem uma micose de unha.";
    await responder({ comCasos: true, passos: [dizer(frase), enviar(), texto("ok")] });
    expect(await casos()).toEqual([]);

    await responder({ comCasos: true, passos: [dizer(frase), dizer(frase), dizer(frase), texto("ok")] });
    expect(corpos).not.toContain(frase);
    expect((await casos()).map((c) => c.title)).toEqual(["Pergunta clínica que precisa de um profissional"]);
  });

  it("preço falado sem ninguém ter perguntado: não sai, e o modelo não empurra a conversa para a equipe", async () => {
    await ligarCamada("restricao_comercial");
    const preco = () => dizer("O plano anual fica em R$ 199,00 por mês.");
    const abrir = chamar("open_human_case", { title: "Preço", summary: "x", blocker: "y", kind: "duvida" });
    const { jobId, erro } = await retomar({ comCasos: true, passos: [preco(), PASSAR, abrir, preco(), preco(), texto("ok")] });
    expect(erro).toBeNull();
    expect(corpos).toEqual([]);
    expect(resultados().match(/handoff_bloqueado_apos_veto_comercial/g)).toHaveLength(2);
    // Da terceira vez em diante o texto com preço nem passa pela cadeia.
    expect(await linhas("select 1 from before_send_traces where organization_id = $1 and job_id = $2", [ORG, jobId])).toHaveLength(2);
    expect(await casos()).toEqual([]);
    expect(await linhas("select force_human from contacts where id = $1", [CONTACT])).toEqual([{ force_human: false }]);
  });
});

describe("a parada depois do envio final sabe o que as ferramentas fizeram", () => {
  const final = (body: string) => chamar("send_message", { body, encerra_turno: true });
  const passosDoLaco = () => registro("info", "laço encerrado após envio final declarado")?.passos;
  const knobs: Cenario["knobs"] = { paradaAposEnvioFinal: "on", followup: FOLLOWUP };

  it("caso aberto no passo anterior: a promessa de pessoa já está cumprida, e o laço para", async () => {
    const abrir = chamar("open_human_case", { title: "Pedido", summary: "x", blocker: "y", kind: "duvida" });
    await responder({ semPassagem: true, knobs, passos: [abrir, final(PROMESSA), enviar()] });
    expect(corpos).toEqual([PROMESSA]);
    expect(passosDoLaco()).toBe(2);
  });

  it("caso aberto pelo próprio sistema, na 2ª promessa: o laço também para", async () => {
    await responder({ semPassagem: true, knobs, passos: [final(PROMESSA), final(PROMESSA), enviar()] });
    expect(corpos).toEqual([PROMESSA]);
    expect(passosDoLaco()).toBe(2);
  });

  it("caso aberto pela insistência clínica: idem", async () => {
    await pool.query("insert into org_guardrail_layers (organization_id, layer, enabled) values ($1,'afirmacao_clinica',true)", [ORG]);
    const clinica = dizer("Pelo que você descreveu, você tem uma micose de unha.");
    await responder({ semPassagem: true, knobs, passos: [clinica, clinica, final(PROMESSA), enviar()] });
    expect(corpos).toEqual([PROMESSA]);
    expect(passosDoLaco()).toBe(3);
  });

  const RETORNO = "Retomamos a conversa daqui a duas horas.";
  const agendar = chamar("schedule_followup", {
    reason: "pediu para retomar",
    promised_at: "2026-09-04T19:30:00.000Z",
    promise: RETORNO,
  });

  it("retorno agendado no passo anterior: o laço para", async () => {
    await responder({ semPassagem: true, knobs, passos: [agendar, final(RETORNO), enviar()] });
    expect(corpos).toEqual([RETORNO]);
    expect(passosDoLaco()).toBe(2);
  });

  it("controle: retorno prometido e não agendado — o laço segue até a ferramenta", async () => {
    await responder({ knobs, passos: [final(RETORNO), agendar, texto("ok")] });
    expect(passosDoLaco()).toBeUndefined();
    expect(await linhas("select 1 from cron_jobs where organization_id = $1")).toHaveLength(1);
  });
});

describe("o que cada envio do turno carrega", () => {
  it("texto e template dividem a mesma contagem, e o teto do turno vale para os dois", async () => {
    await responder({ oficial: true, passos: [modeloDeMensagem(), enviar(), texto("ok")] });
    expect(ordens).toEqual([1, 2]);

    ordens = [];
    await responder({
      oficial: true,
      knobs: { maxSendsPerTurn: 1 },
      passos: [modeloDeMensagem(), modeloDeMensagem(), enviar(), texto("ok")],
    });
    expect(ordens).toEqual([1]);
    expect(resultados().match(/max_sends_per_turn/g)).toHaveLength(2);
  });

  it("a resposta já começou: mensagem nova do cliente não corta o resto dela", async () => {
    await responder({
      canal: async () => {
        if (enviados === 0) await mensagemDoCliente("e mais uma coisa");
        return saiu();
      },
      passos: [enviar(), enviar(), texto("ok")],
    });
    expect(enviados).toBe(2);
  });

  it("a pausa humana antes da primeira mensagem é paga uma vez só", async () => {
    await responder({ passos: [enviar(), texto("ok")] });
    const comUma = registros.filter((x) => x.msg === "atraso humano antes da 1ª bolha").length;
    await responder({ passos: [enviar(), enviar(), texto("ok")] });
    const comDuas = registros.filter((x) => x.msg === "atraso humano antes da 1ª bolha").length;
    expect([comUma, comDuas]).toEqual([1, 1]);
  });

  it("a citação da busca vai para a próxima mensagem, e só para ela", async () => {
    const gravadas: string[] = [];
    const gravar = async (): Promise<ChannelSendResult> => {
      const id = crypto.randomUUID();
      gravadas.push(id);
      await pool.query(
        `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
           type, direction, status, body, sent_via, sent_at)
         values ($1,$2,$3,$4,$5,'text','outbound','sent','resposta','ai', now())`,
        [id, ORG, CONV_COM_CASOS, SESSION_COM_CASOS, CONTACT],
      );
      return { kind: "sent", idempotencyKey: `k-${id}`, messageId: id } as ChannelSendResult;
    };
    const { erro } = await responder({
      comCasos: true,
      canal: gravar,
      passos: [chamar("search_knowledge", { query: "horário" }), enviar(), enviar(), texto("ok")],
    });
    expect(erro).toBeNull();
    const citacoes = await linhas<{ id: string; trecho: string | null }>(
      "select id, metadata->'citations'->0->>'chunk_id' as trecho from messages where organization_id = $1 and direction = 'outbound'",
    );
    expect(gravadas.map((id) => citacoes.find((c) => c.id === id)?.trecho)).toEqual([TRECHO, null]);
  });
});
