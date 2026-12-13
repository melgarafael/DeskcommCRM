import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as FollowupTurn from "@/lib/agent-engine/agent/followup-turn";
import type * as StageClassifier from "@/lib/agent-engine/agent/stage-classifier";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type { LogFields, Logger } from "@/lib/agent-engine/obs/logger";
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

const WORKER = "fim-do-turno";
/** Sexta, 14:30 em São Paulo: dentro da janela de disparo e da de resposta. */
const INSTANTE = new Date("2026-09-04T17:30:00Z");

type Modules = {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  JobSettledError: typeof InboundTurn.JobSettledError;
  createFollowupTurnHandler: typeof FollowupTurn.createFollowupTurnHandler;
  STAGE_CLASSIFIER_INSTRUCTION: typeof StageClassifier.STAGE_CLASSIFIER_INSTRUCTION;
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
type Passo = ReturnType<typeof texto> | ReturnType<typeof chamar>;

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
  canal?: () => ChannelSendResult;
  /** Escrita que falha: a primeira consulta que casar lança. */
  falhar?: RegExp[];
  /** O que a escrita que falha lança. */
  falharCom?: unknown;
  jev?: InboundTurn.InboundTurnDeps["jev"];
}

function modelo(c: Cenario) {
  const passos = [...(c.passos ?? [enviar(), texto("ok")])];
  return async (opts: { tools?: unknown[]; prompt?: unknown }) => {
    if ((opts.tools ?? []).length > 0) return passos.shift() ?? texto("ok");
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
      ...(c.estagioSugerido !== undefined ? { stageClassifier: {} } : {}),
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
        send: async () => (c.canal ?? saiu)(),
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => INSTANTE,
    sleep: async () => {},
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
      : [CONV, SESSION];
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

async function retomar(c: Cenario = {}): Promise<Desfecho> {
  const fronteira = await m.readCurrentServiceBoundary(pool, ORG, CONV);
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
  ] as const) {
    await pool.query(
      `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
       values ($1,$2,$3,'WORKING','\\x00'::bytea) on conflict (id) do nothing`,
      [sessao, ORG, nome],
    );
  }
  for (const [agente, sessao, operador] of [
    [AGENT, SESSION, true],
    [AGENT_SEM_OPERADOR, SESSION_SEM_OPERADOR, false],
  ] as const) {
    await pool.query(
      `insert into ai_agents (id, organization_id, name, system_prompt, kind)
       values ($1,$2,$3,'você é um vendedor','mcp_agent') on conflict (id) do nothing`,
      [agente, ORG, `Agente ${operador ? "com" : "sem"} operador`],
    );
    const { rows } = await pool.query<{ id: string }>(
      `insert into ai_agent_versions (organization_id, agent_id, version_number, system_prompt,
                                      provider, model, channel_session_id, status, published_at, operator_enabled)
       values ($1,$2,1,'você é um vendedor','anthropic','claude-do-fim-do-turno',$3,'published',now(),$4)
       returning id`,
      [ORG, agente, sessao, operador],
    );
    await pool.query("update ai_agents set published_version_id = $1 where id = $2", [rows[0]!.id, agente]);
  }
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
  for (const t of [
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
