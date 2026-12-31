/**
 * A CHAMADA DA PRÉVIA NASCE LIGADA AO RUN QUE A CAUSOU (#4664).
 *
 * ─── O defeito, medido na `main` de 05/12/2026 ────────────────────────────
 *
 * A rota de teste abre uma linha em `ai_agent_runs` (`is_dry_run = true`) e
 * grava cada chamada de modelo em `llm_calls`. O elo entre as duas linhas é a
 * coluna `llm_calls.preview_run_id` (#4426): é por ela que o fechamento soma
 * tokens e custo do PRÓPRIO run (`lib/ai/agents/custo-do-run-de-previa.ts`) e
 * que a aba "Execuções" acha a pergunta e a resposta do teste.
 *
 * O turno principal (`purpose: 'agent_preview'`) e a correção já passavam
 * `previewRunId`. A chamada de FECHAMENTO (`purpose: 'checkpoint'`) montava o
 * pedido à mão, com `tenantId`/`leadId`/`jobId` e sem `previewRunId` — a linha
 * do checkpoint nascia com a coluna NULA e o custo dela ficava fora da soma do
 * run. O mesmo pedido não levava `agentId`, então nem a aba do agente achava a
 * chamada.
 *
 * Os três auxiliares que rodam no turno (`promise_semantic`,
 * `stage_classifier`, `jailbreak_detect`) sofriam do mesmo buraco: recebiam
 * `tenantId`/`leadId`/`jobId` e não tinham por onde herdar o run nem o agente.
 *
 * ─── O que este arquivo prova ────────────────────────────────────────────
 *
 * 1. `rastroDaChamadaDoTurno` é o ÚNICO lugar que decide dono e elo: na prévia
 *    devolve o `agentId` do agente e o `previewRunId` do run; no turno real
 *    devolve `previewRunId: null` (o turno real é chaveado por `job_id`);
 * 2. o fechamento do turno USA esse rastro — não remonta os campos à mão;
 * 3. com o rastro do fechamento, o INSERT real de `llm_calls` grava
 *    `agent_id` e `preview_run_id` (a linha, não a intenção);
 * 4. os três auxiliares repassam os dois campos ao seam.
 *
 * O caso da linha é o que a issue pede como prova: a asserção é sobre os
 * PARÂMETROS do `insert into llm_calls`, depois de o seam rodar de verdade.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type * as SeamDeModelo from "@/lib/agent-engine/edge/llm/run-model-call";

// O seam é dublado para os auxiliares; o caso da LINHA usa `importActual` e o
// seam de verdade com o banco fingido abaixo.
vi.mock("@/lib/agent-engine/edge/llm/run-model-call", async (importOriginal) => {
  const real = await importOriginal<typeof SeamDeModelo>();
  return { ...real, runModelCall: vi.fn() };
});

// O SDK nunca é alcançado: o seam de verdade consome esta resposta.
vi.mock("ai", () => ({
  generateText: vi.fn(async () => ({
    text: "Estamos abertos das 9h às 18h.",
    usage: {
      inputTokens: 10,
      outputTokens: 2,
      inputTokenDetails: { cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    steps: [],
    response: { id: "resp-4664", modelId: "claude-sonnet-5" },
    responseMessages: [],
    toolCalls: [],
    finishReason: "stop",
  })),
  streamText: vi.fn(),
  stepCountIs: () => () => false,
  asSchema: vi.fn(),
  tool: (t: unknown) => t,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/ai/credenciais/login-codex", () => ({
  renovarAssinaturaNoTurno: vi.fn(),
  lerLoginCodexRenovandoSeProxima: vi.fn(),
}));

const ORG = "11111111-1111-4111-8111-111111111111";
const RUN = "22222222-2222-4222-8222-222222222222";
const AGENTE = "33333333-3333-4333-8333-333333333333";

/** Banco fingido: guarda cada `insert into llm_calls` com os parâmetros. */
function poolQueGrava() {
  const inserts: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("insert into llm_calls")) {
      inserts.push({ sql, params });
      return { rows: [{ id: "call-4664" }] };
    }
    if (sql.includes("settings->'llm'")) {
      return {
        rows: [
          {
            llm: {
              provider: "anthropic",
              default_model: "claude-sonnet-5",
              params: {},
              enabled_models: [],
              monthly_budget_cents: null,
            },
          },
        ],
      };
    }
    return { rows: [] };
  });
  return { pool: { query } as never, inserts };
}

const registryAnthropic = {
  anthropic: () => ({
    modelId: "claude-sonnet-5",
    provider: "anthropic.messages",
    specificationVersion: "v3",
    doGenerate: async () => {
      throw new Error("SENTINELA: o dublê do generateText não foi usado");
    },
    doStream: async () => {
      throw new Error("SENTINELA: stream fora do dublê");
    },
  }),
} as never;

/** O rastro que o turno monta — o mesmo que o fechamento passa adiante. */
async function rastro(entrada: {
  agentConfig: { agentId?: string | null } | null;
  preview: { runId?: string | null; agent?: { agentId?: string | null } | null } | null;
}) {
  const mod = (await import("@/lib/agent-engine/agent/inbound-turn")) as unknown as {
    rastroDaChamadaDoTurno?: (e: typeof entrada & { tenantId: string; leadId: string | null }) => {
      tenantId: string;
      leadId: string | null;
      agentId: string | null;
      previewRunId: string | null;
    };
  };
  expect(
    typeof mod.rastroDaChamadaDoTurno,
    "o turno não tem de onde herdar o run: `inbound-turn.ts` não expõe " +
      "`rastroDaChamadaDoTurno`. Sem esse ponto único, o checkpoint da prévia continua " +
      "montando o pedido à mão e grava `llm_calls.preview_run_id` NULO — o custo do " +
      "fechamento fica fora da soma do run (#4664).",
  ).toBe("function");
  return mod.rastroDaChamadaDoTurno!({ tenantId: ORG, leadId: null, ...entrada });
}

describe("a chamada da prévia herda o run e o agente (#4664)", () => {
  it("⭐ na prévia o rastro leva o run do teste e o agente", async () => {
    const r = await rastro({
      agentConfig: { agentId: AGENTE },
      preview: { runId: RUN, agent: { agentId: AGENTE } },
    });

    expect(r).toMatchObject({ tenantId: ORG, agentId: AGENTE, previewRunId: RUN });
  });

  it("no turno real o rastro NÃO inventa elo de prévia", async () => {
    const r = await rastro({ agentConfig: { agentId: AGENTE }, preview: null });

    expect(r.agentId).toBe(AGENTE);
    expect(r.previewRunId).toBeNull();
  });

  it("⭐ o fechamento do turno monta o pedido pelo rastro, não à mão", () => {
    const fonte = readFileSync(
      join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"),
      "utf8",
    );
    const fechamento = /\.\.\.rastroDaChamadaDoTurno\(\{[\s\S]{0,600}?\}\)[\s\S]{0,300}?purpose:\s*'checkpoint'/.exec(
      fonte,
    );

    expect(
      fechamento?.[0] ?? "",
      "o `purpose: 'checkpoint'` de `inbound-turn.ts` não espalha `rastroDaChamadaDoTurno`: " +
        "a chamada de fechamento da prévia continua sem `preview_run_id` e sem `agent_id`, " +
        "e o custo do checkpoint não entra no run que o teste abriu (#4664).",
    ).not.toBe("");
  });

  it("⭐ a linha do fechamento é gravada com agent_id e preview_run_id", async () => {
    const r = await rastro({
      agentConfig: { agentId: AGENTE },
      preview: { runId: RUN, agent: { agentId: AGENTE } },
    });
    const real = await vi.importActual<typeof SeamDeModelo>(
      "@/lib/agent-engine/edge/llm/run-model-call",
    );
    const { pool, inserts } = poolQueGrava();

    await real.runModelCall(
      pool,
      { anthropicApiKey: "sk-de-teste", cacheTtl: "1h" },
      {
        ...r,
        purpose: "checkpoint",
        messages: [{ role: "user", content: "Feche o turno em JSON." }],
      },
      { registry: registryAnthropic },
    );

    expect(inserts, "o fechamento não chegou a gravar nenhuma linha em llm_calls").toHaveLength(1);
    // 15ª coluna do INSERT (índice 14) = `agent_id`; a última = `preview_run_id`.
    expect(
      inserts[0]?.params[14],
      "a linha do checkpoint foi gravada SEM `agent_id` — a aba Execuções do agente não acha " +
        "a chamada que fechou o turno da prévia (#4664).",
    ).toBe(AGENTE);
    expect(
      inserts[0]?.params.at(-1),
      "a linha do checkpoint foi gravada com `preview_run_id` NULO — o custo do fechamento " +
        "fica fora da soma do run de `ai_agent_runs` (#4664).",
    ).toBe(RUN);
  });

  it("o classificador de estágio repassa dono e elo ao seam", async () => {
    const { runModelCall } = await import("@/lib/agent-engine/edge/llm/run-model-call");
    const { classifyStage } = await import("@/lib/agent-engine/agent/stage-classifier");
    vi.mocked(runModelCall).mockResolvedValue({
      result: { text: "contacted" },
    } as Awaited<ReturnType<typeof SeamDeModelo.runModelCall>>);

    await classifyStage(
      {} as never,
      {} as never,
      { tenantId: ORG, leadId: null, jobId: "job-1", agentId: AGENTE, previewRunId: RUN },
      { context: { messages: [] } as never, currentStage: "new" },
      { log: { info: () => {}, warn: () => {}, error: () => {} } },
    );

    const pedido = vi.mocked(runModelCall).mock.calls[0]?.[2];
    expect(
      { agentId: pedido?.agentId, previewRunId: pedido?.previewRunId },
      "o `stage_classifier` da prévia sai sem `agentId`/`previewRunId`: a chamada não " +
        "aparece na aba do agente nem entra na soma do run (#4664).",
    ).toEqual({ agentId: AGENTE, previewRunId: RUN });
  });

  it("o detector de jailbreak repassa dono e elo ao seam", async () => {
    const { runModelCall } = await import("@/lib/agent-engine/edge/llm/run-model-call");
    const { classifyJailbreak } = await import(
      "@/lib/agent-engine/guardrails/jailbreak/classifier"
    );
    vi.mocked(runModelCall).mockResolvedValue({
      result: { text: '{"level":"none","reason":null}' },
    } as Awaited<ReturnType<typeof SeamDeModelo.runModelCall>>);

    await classifyJailbreak(
      {} as never,
      {} as never,
      { tenantId: ORG, leadId: null, jobId: "job-2", agentId: AGENTE, previewRunId: RUN },
      { message: "quanto custa?" },
      { log: { info: () => {}, warn: () => {}, error: () => {} } },
    );

    const pedido = vi.mocked(runModelCall).mock.calls[0]?.[2];
    expect(
      { agentId: pedido?.agentId, previewRunId: pedido?.previewRunId },
      "o `jailbreak_detect` da prévia sai sem `agentId`/`previewRunId`: a chamada não " +
        "aparece na aba do agente nem entra na soma do run (#4664).",
    ).toEqual({ agentId: AGENTE, previewRunId: RUN });
  });

  it("o classificador de promessa repassa dono e elo ao seam", async () => {
    const { runModelCall } = await import("@/lib/agent-engine/edge/llm/run-model-call");
    const { classifyPromise } = await import("@/lib/agent-engine/guardrails/promise/semantic");
    vi.mocked(runModelCall).mockResolvedValue({
      result: { text: '{"isPromise":false,"suspectPhrase":null}' },
    } as Awaited<ReturnType<typeof SeamDeModelo.runModelCall>>);

    await classifyPromise(
      {} as never,
      {} as never,
      { tenantId: ORG, leadId: null, jobId: "job-3", agentId: AGENTE, previewRunId: RUN },
      { candidate: "Olá, tudo bem?" },
      { log: { info: () => {}, warn: () => {}, error: () => {} } },
    );

    const pedido = vi.mocked(runModelCall).mock.calls[0]?.[2];
    expect(
      { agentId: pedido?.agentId, previewRunId: pedido?.previewRunId },
      "o `promise_semantic` da prévia sai sem `agentId`/`previewRunId`: a chamada não " +
        "aparece na aba do agente nem entra na soma do run (#4664).",
    ).toEqual({ agentId: AGENTE, previewRunId: RUN });
  });
});
