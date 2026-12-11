import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as HandoffTecnico from "@/lib/escalacao/handoff-tecnico";
import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as TurnoJaRespondido from "@/lib/agent-engine/agent/turno-ja-respondido";
import type * as Drain from "@/lib/agent-engine/edge/crm/drain";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as ObsLogger from "@/lib/agent-engine/obs/logger";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * #5928 — O ÁUDIO CUJA TRANSCRIÇÃO FICA PRONTA ENTRE A MARCA E A LEITURA.
 *
 * O #5309 fez o turno que estoura `TETO_DA_ESPERA_DA_DERIVACAO_MS` (120 s)
 * gravar uma marca (`conversations.metadata.resposta_sem_texto`) e a reação do
 * worker reenfileirar um turno tardio quando a transcrição ficasse `ready`. Dois
 * furos ficaram de pé, e os dois são de CORRIDA — teste em sequência passa dos
 * dois jeitos:
 *
 *  (a) RESPOSTA DUPLA: a marca era gravada no instante do teto, ANTES de o turno
 *      ler o gatilho. Transcrição que fica `ready` nessa janela faz o turno
 *      responder COM o texto e a marca fica aberta — a reação reemite e a mesma
 *      pergunta é respondida duas vezes, as duas com a transcrição.
 *
 *  (b) SILÊNCIO: a reação fechava a marca (`resolvido_em`) e só DEPOIS emitia o
 *      evento. `emit_event` que falha deixa a marca fechada sem turno nenhum: o
 *      texto chegou e ninguém respondeu.
 *
 * Este arquivo mede os dois no caminho de produção — `createInboundTurnHandler` →
 * `runAgentTurn`, `reagirAConclusaoDeDerivacao`, `drainTick` — contra Postgres
 * real, com modelo fake e canal que conta cada envio, e FORÇA a ordem das
 * operações (a injeção roda na janela, não no instante do teto).
 *
 * A prova do (a) tem duas metades: UMA resposta e NENHUMA marca pendente. Sem a
 * segunda, "uma resposta" também seria o retrato de um turno tardio que nunca
 * nasceu.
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
  max: 4,
});

const ORG = "eec30000-0000-4000-8000-000000000001";
const CONTACT = "eec30000-0000-4000-8000-000000000002";
const SESSION = "eec30000-0000-4000-8000-000000000003";
const CONV = "eec30000-0000-4000-8000-000000000004";

const TRANSCRICAO = "oi, o quarto estava sujo e ninguém apareceu para limpar até agora";

const DRAIN_KNOBS = {
  batchSize: 20,
  intervalMs: 100,
  idleIntervalMs: 100,
  debounceMs: 0,
  reapTimeoutMs: 300_000,
};

type Modules = {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  queue: typeof Queue;
  drainTick: typeof Drain.drainTick;
  createLogger: typeof ObsLogger.createLogger;
  createFakeRegistry: typeof Providers.createFakeRegistry;
  handoff: typeof HandoffTecnico;
  regua: typeof TurnoJaRespondido;
};
let m: Modules;

/** Cada envio que o canal recebeu — o contador da resposta dupla. */
let enviados: string[] = [];

const haSegundos = (s: number): string => new Date(Date.now() - s * 1000).toISOString();

/** O áudio como a ingestão grava: `body` nulo, `media_url` presente, derivação aberta. */
async function audio(em: string): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, media_url, media_mime, media_derived_status, sent_via, sent_at, created_at)
     values ($1,$2,$3,$4,$5,'audio','inbound','delivered',null,$6,'audio/ogg',null,'external_device',$7,$7)`,
    [id, ORG, CONV, SESSION, CONTACT, `https://cdn.example/${id}.ogg`, em],
  );
  return id;
}

/** O worker de derivação terminou: texto pronto, status terminal. */
async function derivar(id: string): Promise<void> {
  await pool.query(
    `update messages set media_derived_status = 'ready', media_derived_text = $2 where id = $1`,
    [id, TRANSCRICAO],
  );
}

async function marcaDaConversa(): Promise<Record<string, unknown> | null> {
  const { rows } = await pool.query<{ metadata: unknown }>(
    `select metadata from conversations where organization_id = $1 and id = $2`,
    [ORG, CONV],
  );
  const metadata = rows[0]?.metadata;
  if (!metadata || typeof metadata !== "object") return null;
  const marca = (metadata as Record<string, unknown>).resposta_sem_texto;
  return marca && typeof marca === "object" ? (marca as Record<string, unknown>) : null;
}

async function eventosDeDespacho(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from event_log
      where organization_id = $1 and event_type = 'ai_agent.dispatch_requested'`,
    [ORG],
  );
  return rows[0]?.n ?? 0;
}

/** As queries que a injeção sabe reconhecer — cada uma é um ponto da linha do tempo. */
const QUERY = {
  /** `loadInboundForJob`: a leitura do corpo do gatilho, logo depois da espera. */
  corpoDoGatilho: "media_derived_text, metadata",
  /** `getLeadContext` começa pelo contato; a 1ª é a abertura, a 2ª é a releitura. */
  contatoDoContexto: "from contacts where organization_id = $1 and id = $2",
};

/**
 * Pool espião: além de falar com o banco, INJETA a conclusão da derivação no
 * ponto exato da corrida — a janela entre a gravação da marca e a leitura que o
 * modelo vê.
 *
 * `gatilhos` são os predicados que disparam a injeção uma única vez cada; o
 * `antes` recebe o motivo do disparo para carimbar a linha do tempo.
 */
function poolEspiao(
  real: pg.Pool,
  gatilhos: Array<{ quando: (sql: string) => boolean; antes: () => Promise<void> }>,
): pg.Pool {
  const jaDisparou = new Set<number>();
  const queryOriginal = real.query.bind(real) as unknown as (
    sql: unknown,
    params?: unknown,
  ) => Promise<unknown>;
  return new Proxy(real, {
    get(alvo, prop, recv) {
      if (prop === "query") {
        return async (sql: unknown, params?: unknown) => {
          const texto = typeof sql === "string" ? sql : "";
          for (const [indice, gatilho] of gatilhos.entries()) {
            if (!jaDisparou.has(indice) && gatilho.quando(texto)) {
              jaDisparou.add(indice);
              await gatilho.antes();
            }
          }
          return queryOriginal(sql, params);
        };
      }
      const valor = Reflect.get(alvo, prop, recv);
      return typeof valor === "function" ? valor.bind(alvo) : valor;
    },
  }) as pg.Pool;
}

const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** Prompt que o modelo recebeu na primeira chamada — é onde a transcrição aparece. */
let promptDoModelo = "";

type PassoDoModelo =
  | { tipo: "tool"; nome: string; entrada: Record<string, unknown> }
  | { tipo: "enviar"; body: string };

/** Modelo fake roteirizado: cada passo é um tool-call; o último encerra o turno. */
/**
 * Corpo único por turno: o gate `spinning` veta `mass_identical` quando a mesma
 * frase já saiu na janela do contato — veto legítimo do produto, que mascararia
 * o que este arquivo mede (o teste passaria a medir o antivírus de repetição).
 */
const corpo = (rotulo: string): string => `${rotulo} (${crypto.randomUUID().slice(0, 8)})`;

function modelo(passos: PassoDoModelo[] = [{ tipo: "enviar", body: corpo("Sinto muito — já estou vendo.") }]) {
  let chamadas = 0;
  return async (opcoes: unknown) => {
    chamadas += 1;
    if (chamadas === 1) promptDoModelo = JSON.stringify(opcoes ?? {});
    const passo = passos[chamadas - 1];
    if (passo === undefined) {
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              commitments: [],
              objections: [],
              next_action: null,
              rolling_summary: "t",
            }),
          },
        ],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: USO,
        warnings: [],
      };
    }
    return {
      content: [
        {
          type: "tool-call" as const,
          toolCallId: `c${chamadas}`,
          toolName: passo.tipo === "enviar" ? "send_message" : passo.nome,
          input: JSON.stringify(passo.tipo === "enviar" ? { body: passo.body } : passo.entrada),
        },
      ],
      finishReason: { unified: "tool-calls" as const, raw: undefined },
      usage: USO,
      warnings: [],
    };
  };
}

/**
 * O turno TARDIO precisa de um corpo diferente do primeiro: o gate `spinning`
 * veta `mass_identical` quando a mesma frase sai duas vezes seguidas — veto
 * legítimo do produto, e que mascararia o que este arquivo mede.
 */
function modeloDoTardio() {
  return modelo([{ tipo: "enviar", body: corpo("Sobre o áudio: já estou cuidando do quarto.") }]);
}

/**
 * Reivindica o próximo job e o roda pelo caminho de produção.
 *
 * `envio: 'failed'` faz o canal recusar o envio (transitório) — o caso em que o
 * texto ainda pode ir no tardio.
 */
async function rodarJob(
  claimed: Queue.JobRow,
  fake: (opcoes: unknown) => Promise<unknown>,
  opcoes: {
    gatilhos?: Array<{ quando: (sql: string) => boolean; antes: () => Promise<void> }>;
    envio?: "sent" | "failed";
  } = {},
): Promise<void> {
  const handler = m.createInboundTurnHandler({
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "chave-de-teste" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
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
    log: m.createLogger(),
    registry: m.createFakeRegistry(fake as never),
    channel: () =>
      ({
        channel: "captura",
        send: async ({ body }: { body: string }) => {
          if (opcoes.envio === "failed") {
            return {
              kind: "failed" as const,
              idempotencyKey: `k${enviados.length + 1}`,
              messageId: null,
              permanente: false,
            };
          }
          enviados.push(body);
          return {
            kind: "sent" as const,
            idempotencyKey: `k${enviados.length}`,
            messageId: crypto.randomUUID(),
          };
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => new Date(),
    sleep: async () => {},
  });
  try {
    await handler(claimed!, poolEspiao(pool, opcoes.gatilhos ?? []), { workerId: "audio-5928" });
  } catch (erro) {
    // Envio `failed` transitório faz o turno pedir retry pela fila (é o desenho):
    // aqui o que interessa é o que ele deixou gravado, não a exceção.
    if (opcoes.envio !== "failed") throw erro;
  }
  await m.queue.completeJob(pool, claimed!.id, "audio-5928");
}

/** Enfileira o turno do gatilho e o REIVINDICA — o que o worker faz antes de rodar. */
async function jobDoTurno(inboundMessageId: string): Promise<Queue.JobRow> {
  const { job } = await m.queue.enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTACT,
    payload: {
      conversation_id: CONV,
      contact_id: CONTACT,
      channel_session_id: SESSION,
      inbound_message_id: inboundMessageId,
      crm_event_id: crypto.randomUUID(),
    },
    maxAttempts: 1,
  });
  const [reivindicado] = await m.queue.claimJobs(pool, { workerId: "audio-5928", maxConcurrency: 1 });
  expect(reivindicado?.id).toBe(job.id);
  return reivindicado!;
}

/** A reação REAL do worker, contra o Postgres real (transporte `pg-como-supabase`). */
async function reagir(
  audioId: string,
  admin: ReturnType<typeof pgComoSupabase> = pgComoSupabase(pool),
): Promise<HandoffTecnico.ReacaoAposDerivacao> {
  return m.handoff.reagirAConclusaoDeDerivacao(admin, {
    organizationId: ORG,
    conversationId: CONV,
    messageId: audioId,
    requestId: crypto.randomUUID(),
  });
}

/** O turno tardio, pelo caminho de produção: drain → claim → handler. */
async function rodarTurnoTardio(
  fake: (opcoes: unknown) => Promise<unknown>,
): Promise<string | null> {
  await m.drainTick(pool, DRAIN_KNOBS, m.createLogger());
  // O drain nasce o job com `run_after` no instante do tick; o claim compara com
  // `now()` e perde a corrida por milissegundos. Insistir é o que o worker faz.
  let claimed: Queue.JobRow | undefined;
  for (let tentativa = 0; tentativa < 20 && claimed === undefined; tentativa += 1) {
    [claimed] = await m.queue.claimJobs(pool, { workerId: "audio-5928", maxConcurrency: 1 });
    if (claimed === undefined) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (!claimed) return null;
  await rodarJob(claimed, fake);
  return claimed.id;
}

beforeAll(async () => {
  m = {
    createInboundTurnHandler: (await import("@/lib/agent-engine/agent/inbound-turn"))
      .createInboundTurnHandler,
    queue: await import("@/lib/agent-engine/queue/queue"),
    drainTick: (await import("@/lib/agent-engine/edge/crm/drain")).drainTick,
    createLogger: (await import("@/lib/agent-engine/obs/logger")).createLogger,
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
    handoff: await import("@/lib/escalacao/handoff-tecnico"),
    regua: await import("@/lib/agent-engine/agent/turno-ja-respondido"),
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'audio-marca-leitura','Audio Marca Leitura','Audio Marca Leitura')
     on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'audio-5928-session','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  // Janela anti-ban aberta 24 h: sem isto, fora das 7h–22h o turno vira
  // `job_settled` (adiado para a abertura) e o teste mede o relógio da máquina.
  await pool.query(
    `insert into channel_knobs (organization_id, channel_session_id, throttle_ms, jitter_max_ms,
                                window_start_hour, window_end_hour, resposta_start_hour, resposta_end_hour,
                                timezone, allow_sunday)
     values ($1,$2,0,0,0,24,0,24,'UTC',true) on conflict do nothing`,
    [ORG, SESSION],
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
  // Agente PUBLICADO para a sessão: é a premissa que o `drainTick` cobra para
  // enfileirar o turno (sem ninguém que possa atender, ele pula de propósito para
  // não pagar LLM com o agente desligado). Sem isto o tardio nunca nasceria no
  // teste, e o teste mediria a guarda de custo em vez do #5928.
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt)
     values ($1,$2,'Agente do audio','você é um atendente') on conflict (id) do nothing`,
    ["eec30000-0000-4000-8000-0000000000a1", ORG],
  );
  await pool.query(
    `insert into ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt,
                                    provider, model, channel_session_id, status, published_at)
     values ($1,$2,$3,1,'você é um atendente','anthropic','claude-sonnet-4-6',$4,'published',now())
     on conflict (id) do nothing`,
    ["eec30000-0000-4000-8000-0000000000a2", ORG, "eec30000-0000-4000-8000-0000000000a1", SESSION],
  );
  await pool.query(`update ai_agents set published_version_id = $1 where id = $2`, [
    "eec30000-0000-4000-8000-0000000000a2",
    "eec30000-0000-4000-8000-0000000000a1",
  ]);
});

beforeEach(async () => {
  enviados = [];
  promptDoModelo = "";
  await pool.query("delete from send_ledger where organization_id = $1", [ORG]);
  await pool.query("delete from messages where organization_id = $1", [ORG]);
  await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  await pool.query("delete from event_log where organization_id = $1", [ORG]);
  await pool.query("delete from conversations where organization_id = $1", [ORG]);
  await pool.query("delete from contacts where organization_id = $1", [ORG]);
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1,$2,'Cliente de teste','+5511999990001')`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [CONV, ORG, CONTACT, SESSION],
  );
});

afterAll(async () => {
  await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  await pool.query("delete from event_log where organization_id = $1", [ORG]);
  await pool.end();
});

describe("#5928 — transcrição entre a marca e a leitura", () => {
  it("(a) a transcrição fica pronta antes da leitura: UMA resposta e NENHUMA marca", async () => {
    // O áudio já passou do teto desde a chegada: a espera termina em
    // `teto_da_espera` sem dormir, e é ali que a marca nascia (#5309).
    const audioId = await audio(haSegundos(121));
    const job = await jobDoTurno(audioId);

    // A ORDEM FORÇADA: a derivação conclui DEPOIS da espera e ANTES da leitura do
    // corpo do gatilho — a janela que o teste em sequência não reproduz.
    let marcaNaLeitura: Record<string, unknown> | null = null;
    let derivouEm: Date | null = null;
    await rodarJob(job, modelo(), {
      gatilhos: [
        {
          quando: (sql) => sql.includes(QUERY.corpoDoGatilho),
          antes: async () => {
            marcaNaLeitura = await marcaDaConversa();
            await derivar(audioId);
            derivouEm = new Date();
          },
        },
      ],
    });

    expect(derivouEm, "a injeção não rodou — fixture errada").not.toBeNull();
    // O turno LEU o texto: a transcrição está no prompt do modelo.
    expect(promptDoModelo).toContain(TRANSCRICAO);
    // E respondeu. UMA vez.
    expect(enviados, "o turno original não respondeu").toHaveLength(1);

    const marca = await marcaDaConversa();
    process.stderr.write(
      `[#5928] (a) marca antes da leitura: ${marcaNaLeitura === null ? "nenhuma" : "aberta"} → ` +
        `derivação ${derivouEm!.toISOString()} → 1 resposta; marca depois: ` +
        `${marca === null ? "nenhuma" : JSON.stringify(marca)}\n`,
    );

    // NENHUMA marca: o turno respondeu com o texto, então não há o que reemitir.
    expect(marca, "a marca nasceu de uma resposta que já levou a transcrição").toBeNull();

    // A DECISÃO de reemissão: nada a fazer. Era aqui que a resposta dupla nascia.
    const antes = await eventosDeDespacho();
    expect(await reagir(audioId)).toEqual({ acao: "nada", porque: "sem_marca" });
    expect(await eventosDeDespacho(), "a reação enfileirou um turno tardio").toBe(antes);

    // E o caminho inteiro (drain → turno): nenhuma segunda resposta.
    expect(await rodarTurnoTardio(modelo())).toBeNull();
    expect(enviados, "o cliente recebeu a MESMA resposta duas vezes").toHaveLength(1);
  });

  it("(a) controle: sem o texto na leitura, a marca nasce e o tardio responde UMA vez", async () => {
    const audioId = await audio(haSegundos(121));
    const job = await jobDoTurno(audioId);

    await rodarJob(job, modelo());
    expect(promptDoModelo).not.toContain(TRANSCRICAO);
    expect(enviados).toHaveLength(1);

    const marca = await marcaDaConversa();
    expect(marca, "o turno respondeu sem o texto e não deixou marca (#5309)").not.toBeNull();
    expect(marca!.texto_usado_em, "marcou 'texto usado' sem ter lido o texto").toBeUndefined();

    // A transcrição chega DEPOIS: é o desenho do #5309.
    await derivar(audioId);
    expect(await reagir(audioId)).toEqual({
      acao: "responder",
      motivo: m.handoff.MOTIVO_DO_TURNO_TARDIO,
    });
    const fechada = await marcaDaConversa();
    expect(fechada!.resolvido_em, "a marca não foi fechada depois do evento").toBeTruthy();
    expect(fechada!.motivo_do_fechamento).toBe(m.handoff.MOTIVO_DO_TURNO_TARDIO);

    // O turno tardio roda e responde com a transcrição — UMA vez a mais.
    expect(await rodarTurnoTardio(modeloDoTardio()), "o turno tardio não foi enfileirado").not.toBeNull();
    expect(promptDoModelo).toContain(TRANSCRICAO);
    expect(enviados).toHaveLength(2);

    // E uma SEGUNDA conclusão da mesma derivação não duplica.
    const antes = await eventosDeDespacho();
    expect(await reagir(audioId)).toEqual({ acao: "nada", porque: "ja_resolvido" });
    expect(await eventosDeDespacho()).toBe(antes);
    expect(enviados).toHaveLength(2);
  });

  it("(a) releitura no meio do turno: o modelo relê, vê o texto e a marca diz que foi usado", async () => {
    const audioId = await audio(haSegundos(121));
    const job = await jobDoTurno(audioId);

    // Aqui a derivação fica pronta DEPOIS da abertura (a marca já nasceu, porque a
    // abertura leu `[audio]`) e ANTES da releitura de `get_lead_context` — a
    // janela que a issue #5928 mede como "larga, dura o tempo do modelo".
    let derivouEm: Date | null = null;
    let leiturasDeContato = 0;
    await rodarJob(
      job,
      modelo([
        { tipo: "tool", nome: "get_lead_context", entrada: {} },
        { tipo: "enviar", body: corpo("Sobre o quarto sujo: já estou resolvendo.") },
      ]),
      {
        gatilhos: [
          {
            quando: (sql) => {
              if (!sql.includes(QUERY.contatoDoContexto)) return false;
              leiturasDeContato += 1;
              return leiturasDeContato === 2;
            },
            antes: async () => {
              await derivar(audioId);
              derivouEm = new Date();
            },
          },
        ],
      },
    );

    expect(derivouEm, "a releitura não aconteceu — o modelo não chamou get_lead_context").not.toBeNull();
    expect(enviados, "o turno não respondeu").toHaveLength(1);

    const marca = await marcaDaConversa();
    process.stderr.write(
      `[#5928] (a-releitura) derivação ${derivouEm!.toISOString()} entre abertura e releitura; ` +
        `marca: ${JSON.stringify(marca)}\n`,
    );
    // A resposta saiu DEPOIS de o turno ver o texto: a marca declara isso e o
    // tardio não pode responder o mesmo de novo.
    expect(marca, "a marca sumiu na releitura").not.toBeNull();
    expect(marca!.texto_usado_em, "marcou sem registrar que o texto foi usado").toBeTruthy();
    expect(marca!.motivo_do_fechamento).toBe(m.handoff.MOTIVO_DO_TEXTO_USADO);

    const antes = await eventosDeDespacho();
    expect(await reagir(audioId)).toEqual({ acao: "nada", porque: "texto_ja_usado_no_turno" });
    expect(await eventosDeDespacho()).toBe(antes);
    expect(await rodarTurnoTardio(modelo())).toBeNull();
    expect(enviados, "o cliente recebeu a MESMA resposta duas vezes").toHaveLength(1);
  });

  it("(b) SILÊNCIO: `emit_event` que falha NÃO fecha a marca — o texto ainda sai", async () => {
    const audioId = await audio(haSegundos(121));
    const job = await jobDoTurno(audioId);
    await rodarJob(job, modelo());
    await derivar(audioId);

    // O transporte do worker falhou no emit: com a ordem antiga a marca era
    // fechada antes, e o texto chegava para ninguém.
    const sabotado = pgComoSupabase(pool);
    const rpcReal = sabotado.rpc.bind(sabotado);
    (sabotado as unknown as { rpc: unknown }).rpc = async (
      nome: string,
      args: Record<string, unknown>,
    ) => {
      if (nome === "emit_event") return { data: null, error: { message: "emit_event fora do ar" } };
      return rpcReal(nome, args);
    };

    expect(await reagir(audioId, sabotado)).toEqual({
      acao: "nada",
      porque: "reenfileirar_falhou",
    });

    const marcaDepoisDaFalha = await marcaDaConversa();
    expect(
      marcaDepoisDaFalha!.resolvido_em,
      "a marca foi fechada sem o evento sair — marca perdida (silêncio)",
    ).toBeUndefined();

    // A próxima conclusão (o retry do worker) encontra a marca aberta e emite.
    expect(await reagir(audioId)).toEqual({
      acao: "responder",
      motivo: m.handoff.MOTIVO_DO_TURNO_TARDIO,
    });
    expect(await rodarTurnoTardio(modeloDoTardio())).not.toBeNull();
    expect(promptDoModelo).toContain(TRANSCRICAO);
    expect(enviados).toHaveLength(2);
  });

  it("envio que falhou não vira 'texto usado': o tardio ainda leva a transcrição", async () => {
    const audioId = await audio(haSegundos(121));
    const job = await jobDoTurno(audioId);

    // A abertura lê `[audio]` (marca nasce), a releitura vê a transcrição e o
    // ENVIO FALHA: o turno leu o texto, mas ninguém recebeu nada.
    let leiturasDeContato = 0;
    await rodarJob(
      job,
      modelo([
        { tipo: "tool", nome: "get_lead_context", entrada: {} },
        { tipo: "enviar", body: corpo("Sobre o quarto sujo: já estou resolvendo.") },
      ]),
      {
        gatilhos: [
          {
            quando: (sql) => {
              if (!sql.includes(QUERY.contatoDoContexto)) return false;
              leiturasDeContato += 1;
              return leiturasDeContato === 2;
            },
            antes: async () => derivar(audioId),
          },
        ],
        envio: "failed",
      },
    );

    expect(enviados).toHaveLength(0);
    const marca = await marcaDaConversa();
    expect(marca, "a abertura leu sem o texto e não deixou marca").not.toBeNull();
    expect(
      marca!.texto_usado_em,
      "marcou 'texto usado' sem envio aceito — troca a resposta dupla por silêncio",
    ).toBeUndefined();

    // O texto ainda pode sair: a marca está aberta e a reação reemite.
    expect(await reagir(audioId)).toEqual({
      acao: "responder",
      motivo: m.handoff.MOTIVO_DO_TURNO_TARDIO,
    });
  });
});