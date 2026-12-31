import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

import type * as Credentials from "@/lib/agent-engine/edge/llm/credentials";
import type * as Admin from "@/lib/supabase/admin";

vi.mock("@/lib/agent-engine/edge/llm/credentials", async (original) => {
  const real = await original<typeof Credentials>();
  return {
    ...real,
    resolveOrgLlmConfig: async (...args: Parameters<typeof real.resolveOrgLlmConfig>) =>
      args[3]?.provider === "elevenlabs"
        ? {
            provider: "elevenlabs",
            apiKey: "chave-de-teste",
            origemDaChave: "credencial_da_organizacao",
            orcamento: { modo: "off", tetoCents: null },
            orcamentoIndisponivelPorque: null,
          }
        : real.resolveOrgLlmConfig(...args),
  };
});

vi.mock("@/lib/supabase/admin", async (original) => {
  const real = await original<typeof Admin>();
  return {
    ...real,
    createAdminClient: () =>
      Object.defineProperty(Object.create(real.createAdminClient()), "storage", {
        value: { from: () => ({ upload: async () => ({ error: null }) }) },
      }),
  };
});

import { createInboundTurnHandler } from "@/lib/agent-engine/agent/inbound-turn";
import { registrarCustoDeVoz } from "@/lib/agent-engine/edge/crm/send-voice";
import { createFakeRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import * as queue from "@/lib/agent-engine/queue/queue";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});

const ORG = "c4228000-0000-4000-8000-000000000001";
const OUTRA_ORG = "c4228000-0000-4000-8000-000000000002";
const AGENTE = "c4228000-0000-4000-8000-000000000003";
const SESSAO = "c4228000-0000-4000-8000-000000000004";
const CONTATO = "c4228000-0000-4000-8000-000000000005";
const CONVERSA = "c4228000-0000-4000-8000-000000000006";
const OUTRO_CONTATO = "c4228000-0000-4000-8000-000000000007";
const OUTRA_CONVERSA = "c4228000-0000-4000-8000-000000000008";
const WORKER = "teto-de-voz";

type Quando = "sempre" | "espelhar" | "quando_pede" | "agente_decide";
type Envio = { body: string; jobId: string; voz?: { motivo: never; upload: (a: Buffer, m: string) => Promise<string> } };

const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const FECHAMENTO = JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "resumo" });

let saidas: Array<"voz" | "texto"> = [];

const supabaseDoTeste = {
  from: (tabela: string) => ({
    insert: async (linha: Record<string, unknown>) => {
      const colunas = Object.keys(linha);
      await pool.query(
        `insert into ${tabela} (${colunas.join(",")}) values (${colunas.map((_, i) => `$${i + 1}`).join(",")})`,
        Object.values(linha),
      );
      return { error: null };
    },
  }),
} as never;

function modelo(envios: Array<boolean | undefined>) {
  let proximo = 0;
  return async (opts: { tools?: unknown[] }) => {
    const responde = (content: unknown[], unified: "stop" | "tool-calls") => ({
      content,
      finishReason: { unified, raw: undefined },
      usage: USO,
      warnings: [],
    });
    if ((opts.tools ?? []).length === 0 || proximo >= envios.length)
      return responde([{ type: "text", text: FECHAMENTO }], "stop");
    const falar = envios[proximo++];
    return responde(
      [
        {
          type: "tool-call",
          toolCallId: `c${proximo}`,
          toolName: "send_message",
          input: JSON.stringify({
            body: `Explico o produto com calma, código ${crypto.randomUUID().slice(0, 8)}.`,
            ...(falar === undefined ? {} : { falar }),
          }),
        },
      ],
      "tool-calls",
    );
  };
}

async function publicar(quando: Quando, maximo: number | null) {
  const { rows } = await pool.query<{ id: string }>(
    `insert into ai_agent_versions (organization_id, agent_id, version_number, system_prompt, provider, model,
                                    channel_session_id, status, published_at, voz_enabled, voz_quando, voz_max_por_conversa)
     select $1, $2, coalesce(max(version_number), 0) + 1, 'você explica os produtos', 'anthropic', 'claude-da-voz',
            $3, 'published', now(), true, $4, $5
       from ai_agent_versions where agent_id = $2
     returning id`,
    [ORG, AGENTE, SESSAO, quando, maximo],
  );
  await pool.query("update ai_agents set published_version_id = $1 where id = $2", [rows[0]!.id, AGENTE]);
}

async function turno(
  envios: Array<boolean | undefined>,
  opcoes: { tipo?: "text" | "audio"; texto?: string; conversa?: string; contato?: string; db?: pg.Pool } = {},
) {
  const conversa = opcoes.conversa ?? CONVERSA;
  const contato = opcoes.contato ?? CONTATO;
  const mensagem = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at)
     values ($1,$2,$3,$4,$5,$6,'inbound','delivered',$7,'external_device',clock_timestamp(),clock_timestamp())`,
    [mensagem, ORG, conversa, SESSAO, contato, opcoes.tipo ?? "text", opcoes.texto ?? "Como funciona?"],
  );
  const { job } = await queue.enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: contato,
    payload: {
      conversation_id: conversa,
      contact_id: contato,
      channel_session_id: SESSAO,
      inbound_message_id: mensagem,
      crm_event_id: crypto.randomUUID(),
    },
    maxAttempts: 1,
  });
  const [claimed] = await queue.claimJobs(pool, { workerId: WORKER, maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  saidas = [];
  const handler = createInboundTurnHandler({
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "fake" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
      maxSendsPerTurn: 10,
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
    log: createLogger(),
    registry: createFakeRegistry(modelo(envios) as never),
    channel: () =>
      ({
        channel: "captura",
        send: async (envio: Envio) => {
          if (envio.voz) {
            await envio.voz.upload(Buffer.from("mp3"), "audio/mpeg");
            registrarCustoDeVoz({
              supabase: supabaseDoTeste,
              organizationId: ORG,
              jobId: envio.jobId,
              caracteres: envio.body.length,
              modelId: "eleven_multilingual_v2",
              motivo: envio.voz.motivo,
            });
          }
          saidas.push(envio.voz ? "voz" : "texto");
          return { kind: "sent" as const, idempotencyKey: crypto.randomUUID(), messageId: crypto.randomUUID() };
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => new Date("2026-09-04T17:30:00Z"),
    sleep: async () => {},
  });
  await handler(claimed!, opcoes.db ?? pool, { workerId: WORKER });
  await queue.completeJob(pool, claimed!.id, WORKER);
  await vi.waitFor(async () => {
    const { rows } = await pool.query(
      "select 1 from llm_calls where job_id = $1 and purpose = 'sintese_de_voz'",
      [job.id],
    );
    expect(rows).toHaveLength(saidas.filter((s) => s === "voz").length);
  });
  return saidas;
}

async function motivos() {
  const { rows } = await pool.query<{ motivo_da_voz: string | null }>(
    "select motivo_da_voz from llm_calls where organization_id = $1 and purpose = 'sintese_de_voz' order by created_at",
    [ORG],
  );
  return rows.map((r) => r.motivo_da_voz);
}

beforeAll(async () => {
  for (const [org, slug] of [
    [ORG, "teto-de-voz"],
    [OUTRA_ORG, "teto-de-voz-outra"],
  ])
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name, settings)
       values ($1,$2,'Teto de voz','Teto de voz','{"voz":{"voice_id":"voz-1"}}')`,
      [org, slug],
    );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'teto-de-voz','WORKING','\\x00'::bytea)`,
    [SESSAO, ORG],
  );
  for (const [contato, conversa, telefone] of [
    [CONTATO, CONVERSA, "+5511900004228"],
    [OUTRO_CONTATO, OUTRA_CONVERSA, "+5511900004229"],
  ]) {
    await pool.query("insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Cliente',$3)", [
      contato,
      ORG,
      telefone,
    ]);
    await pool.query(
      `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
       values ($1,$2,$3,$4,'ai_handling',false)`,
      [conversa, ORG, contato, SESSAO],
    );
  }
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt, kind)
     values ($1,$2,'Leo','você explica os produtos','mcp_agent')`,
    [AGENTE, ORG],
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
  await pool.query("delete from llm_calls");
  await pool.query("delete from messages where organization_id = $1", [ORG]);
});

afterAll(() => pool.end());

describe("teto de notas de voz escolhidas pelo agente", () => {
  it("sem número, o agente fala quantas vezes escolher", async () => {
    await publicar("agente_decide", null);
    expect(await turno([true, true, true])).toEqual(["voz", "voz", "voz"]);
  });

  it("a nota N+1 sai em texto no mesmo turno e no turno seguinte; depois de 24 horas volta a falar", async () => {
    await publicar("agente_decide", 2);
    expect(await turno([true, undefined, true, true])).toEqual(["voz", "texto", "voz", "texto"]);
    expect(await turno([true])).toEqual(["texto"]);

    await pool.query("update llm_calls set created_at = now() - interval '23 hours 59 minutes'");
    expect(await turno([true])).toEqual(["texto"]);

    await pool.query("update llm_calls set created_at = now() - interval '24 hours 1 minute'");
    expect(await turno([true])).toEqual(["voz"]);
  });

  it("o teto é de cada conversa e de cada organização", async () => {
    await publicar("agente_decide", 1);
    expect(await turno([true], { conversa: OUTRA_CONVERSA, contato: OUTRO_CONTATO })).toEqual(["voz"]);
    await pool.query(
      `insert into llm_calls (organization_id, job_id, purpose, provider, model, motivo_da_voz)
       select $1, id, 'sintese_de_voz', 'elevenlabs', 'eleven_multilingual_v2', 'escolha_do_agente'
         from job_queue where organization_id = $2`,
      [OUTRA_ORG, ORG],
    );
    expect(await turno([true])).toEqual(["voz"]);
    expect(await turno([true])).toEqual(["texto"]);
  });

  it("quem manda áudio continua recebendo áudio com o teto gasto, e o espelho não gasta o teto", async () => {
    await publicar("agente_decide", 1);
    expect(await turno([undefined, undefined], { tipo: "audio" })).toEqual(["voz", "voz"]);
    expect(await turno([true])).toEqual(["voz"]);
    expect(await turno([true])).toEqual(["texto"]);
    expect(await turno([undefined], { tipo: "audio" })).toEqual(["voz"]);
    expect(await motivos()).toEqual(["espelho", "espelho", "escolha_do_agente", "espelho"]);
  });

  it("'sempre' e o pedido do cliente não são barrados pelo número gravado", async () => {
    await publicar("sempre", 1);
    expect(await turno([undefined, undefined])).toEqual(["voz", "voz"]);
    await publicar("quando_pede", 1);
    expect(await turno([undefined, undefined], { texto: "Pode me mandar um áudio?" })).toEqual(["voz", "voz"]);
    expect(await motivos()).toEqual(["sempre", "sempre", "pedido_do_cliente", "pedido_do_cliente"]);
  });

  it("chamada que não é voz fica sem motivo", async () => {
    await publicar("agente_decide", null);
    await turno([true]);
    const { rows } = await pool.query(
      "select count(*)::int as total, count(motivo_da_voz)::int as com_motivo from llm_calls where organization_id = $1 and purpose <> 'sintese_de_voz'",
      [ORG],
    );
    expect(rows[0].total).toBeGreaterThan(0);
    expect(rows[0].com_motivo).toBe(0);
  });

  it("se a contagem falhar, o turno termina e a resposta sai em texto", async () => {
    await publicar("agente_decide", 5);
    const comFalha = new Proxy(pool, {
      get(alvo, chave) {
        if (chave === "query")
          return (sql: unknown, params?: unknown[]) =>
            /motivo_da_voz = \$3/.test(String(sql))
              ? Promise.reject(new Error("contagem fora"))
              : (pool.query as (a: unknown, b?: unknown[]) => Promise<unknown>)(sql, params);
        const valor = Reflect.get(alvo, chave) as unknown;
        return typeof valor === "function" ? valor.bind(alvo) : valor;
      },
    });
    expect(await turno([true], { db: comFalha })).toEqual(["texto"]);
  });

  it("o banco recusa motivo fora da lista e teto fora da faixa", async () => {
    await expect(
      pool.query("insert into llm_calls (organization_id, provider, model, motivo_da_voz) values ($1,'x','y','outro')", [ORG]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(publicar("agente_decide", 0)).rejects.toMatchObject({ code: "23514" });
    await expect(publicar("agente_decide", 101)).rejects.toMatchObject({ code: "23514" });
  });
});
