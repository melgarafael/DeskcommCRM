// @vitest-environment node
/**
 * O "Custo máximo por atendimento" no seam por onde toda chamada de modelo passa.
 *
 * O laço é o do SDK de verdade, com modelo falso; o banco falso guarda o que o
 * seam grava em `llm_calls` e soma de volta, como o SQL faz.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tool } from "ai";
import { z } from "zod";

import {
  LlmBudgetExceededError,
  LlmTetoDoAtendimentoError,
  normalizarErroDoProvedor,
} from "@/lib/agent-engine/edge/llm/erro-do-provedor";
import { createFakeRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { costCents } from "@/lib/agent-engine/edge/llm/pricing";
import { runModelCall } from "@/lib/agent-engine/edge/llm/run-model-call";

const ORG = "33333333-3333-4333-8333-333333333333";
const JOB = "44444444-4444-4444-8444-444444444444";
const MODELO = "claude-sonnet-5";
const ENTRADA = 100_000;
const CUSTO_DO_PASSO = costCents(MODELO, { inputTokens: ENTRADA, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }) ?? 0;

let gravadas: Array<{ status: string; codigo: string | null }> = [];
let gastoAnterior: number | "erro" = 0;
let consultasDeGasto: unknown[][] = [];

const db = {
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("sum(cost_cents)")) {
      consultasDeGasto.push(params);
      if (gastoAnterior === "erro") throw new Error("banco fora");
      return { rows: [{ gasto: String(gastoAnterior) }] };
    }
    if (sql.includes("insert into llm_calls")) {
      const codigo = params.find((p) => p === "limite_por_atendimento");
      gravadas.push({ status: codigo ? "error" : "ok", codigo: (codigo as string) ?? null });
      return { rows: [{ id: "llm-1" }] };
    }
    if (sql.includes("settings->'llm'")) {
      return { rows: [{ llm: { provider: "anthropic", default_model: MODELO, params: {}, enabled_models: [] } }] };
    }
    return { rows: [] };
  }),
};

let passos = 0;
/** Pede a ferramenta em `ate` passos e então responde texto. */
const modelo = (ate: number) =>
  createFakeRegistry((async () => {
    passos += 1;
    const pede = passos <= ate;
    return {
      content: pede
        ? [{ type: "tool-call", toolCallId: `c${passos}`, toolName: "anotar", input: "{}" }]
        : [{ type: "text", text: "fim" }],
      finishReason: { unified: pede ? "tool-calls" : "stop", raw: undefined },
      usage: {
        inputTokens: { total: ENTRADA, noCache: ENTRADA, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    };
  }) as never);

const chamar = (ate: number, centavos?: number, jaRespondeu = false) =>
  runModelCall(
    db as never,
    { anthropicApiKey: "chave-de-teste" } as never,
    {
      tenantId: ORG,
      jobId: JOB,
      purpose: "agent_turn",
      system: "s",
      messages: [{ role: "user", content: "oi" }],
      tools: { anotar: tool({ description: "x", inputSchema: z.object({}), execute: async () => ({ ok: true }) }) },
      maxSteps: 8,
      ...(centavos === undefined ? {} : { tetoDeCusto: { centavos, jaRespondeu: () => jaRespondeu } }),
    } as never,
    { registry: modelo(ate) },
  );

beforeEach(() => {
  gravadas = [];
  gastoAnterior = 0;
  consultasDeGasto = [];
  passos = 0;
});

describe("custo máximo por atendimento", () => {
  it("o modelo do teste tem preço — senão o resto passaria por não medir nada", () => {
    expect(CUSTO_DO_PASSO).toBeGreaterThan(1);
  });

  it("para no passo que chega ao teto; sem resposta ao cliente, lança o erro que a escolta trata", async () => {
    const erro = await chamar(6, CUSTO_DO_PASSO * 2).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(LlmTetoDoAtendimentoError);
    expect(erro).toBeInstanceOf(LlmBudgetExceededError);
    expect((erro as LlmTetoDoAtendimentoError).terminal).toBe(true);
    expect(passos).toBe(2);
    expect(gravadas.map((g) => g.status), "o gasto feito fica registrado").toEqual(["ok"]);
  });

  it("com o cliente já respondido, para e devolve o resultado marcado", async () => {
    const r = await chamar(6, CUSTO_DO_PASSO * 2, true);
    expect(passos).toBe(2);
    expect(r.cortadaPeloTeto).toBe(true);
  });

  it("abaixo do teto, o laço roda inteiro e nada é marcado", async () => {
    const r = await chamar(3, CUSTO_DO_PASSO * 10);
    expect(passos).toBe(4);
    expect(r.cortadaPeloTeto).toBeUndefined();
  });

  it("o último passo passou do teto, mas o laço já tinha acabado: não é corte", async () => {
    const r = await chamar(1, CUSTO_DO_PASSO * 1.5);
    expect(passos).toBe(2);
    expect(r.cortadaPeloTeto).toBeUndefined();
  });

  it("o que o atendimento já gastou conta, lido por organização e job", async () => {
    gastoAnterior = CUSTO_DO_PASSO;
    await expect(chamar(6, CUSTO_DO_PASSO * 2)).rejects.toBeInstanceOf(LlmTetoDoAtendimentoError);
    expect(passos).toBe(1);
    expect(consultasDeGasto[0]).toEqual([ORG, JOB]);
  });

  it("teto já alcançado: recusa antes do provedor, e a recusa aparece em Execuções", async () => {
    gastoAnterior = 60;
    const erro = await chamar(1, 50).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(LlmTetoDoAtendimentoError);
    expect(passos).toBe(0);
    expect(gravadas).toEqual([{ status: "error", codigo: "limite_por_atendimento" }]);
    expect(normalizarErroDoProvedor(erro, (t) => t).error_code).toBe("limite_por_atendimento");
  });

  it("sem conseguir ler o gasto, o atendimento segue — e o que esta chamada gasta ainda conta", async () => {
    gastoAnterior = "erro";
    await expect(chamar(6, CUSTO_DO_PASSO * 2)).rejects.toBeInstanceOf(LlmTetoDoAtendimentoError);
    expect(passos).toBe(2);
  });

  it("chamada sem teto não consulta gasto nenhum", async () => {
    await chamar(1);
    expect(consultasDeGasto).toEqual([]);
  });
});
