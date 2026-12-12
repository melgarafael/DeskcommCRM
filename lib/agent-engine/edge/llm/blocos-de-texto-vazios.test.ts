/**
 * Bloco de texto vazio não sai do seam (`blocos-de-texto-vazios.ts`).
 *
 * O defeito, medido numa instalação: agente na OpenAI (GPT-6.1 Terra) e fechamento
 * do turno (`checkpoint`) na Anthropic (Haiku 5.5, pelo binding do ponto). Em todo
 * turno com ferramenta, o fechamento caía com 400
 * `messages: text content blocks must be non-empty` — a OpenAI devolve uma parte de
 * texto vazia ao lado da chamada de ferramenta, a fita do turno a carrega, e a
 * Anthropic recusa o pedido inteiro.
 *
 * Duas camadas: a função pura (o que sai e o que fica) e o seam (a fita da OpenAI
 * chega ao `generateText` da Anthropic sem o bloco vazio). Mesmo molde de dublê de
 * `run-model-call.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

import { generateText, streamText, type ModelMessage } from "ai";

import { semBlocosDeTextoVazios } from "@/lib/agent-engine/edge/llm/blocos-de-texto-vazios";
import { runModelCall } from "@/lib/agent-engine/edge/llm/run-model-call";

vi.mock("ai", () => ({
  generateText: vi.fn(),
  streamText: vi.fn(),
  stepCountIs: () => () => false,
  asSchema: vi.fn(),
  tool: (t: unknown) => t,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/ai/credenciais/login-codex", () => ({
  renovarAssinaturaNoTurno: vi.fn(),
  lerLoginCodexRenovandoSeProxima: vi.fn(async () => ({
    access_token: "token-de-assinatura-de-teste",
    refresh_token: "refresh-de-teste",
    expires_at: Date.now() + 60_000,
  })),
}));

const ORG = "55555555-5555-4555-8555-555555555555";

/** A fita de um turno da OpenAI: o passo que só chama ferramenta traz um texto vazio. */
const FITA_DA_OPENAI: ModelMessage[] = [
  { role: "user", content: "Quero agendar para amanhã às 10h" },
  {
    role: "assistant",
    content: [
      { type: "text", text: "" },
      { type: "tool-call", toolCallId: "call-1", toolName: "update_lead_state", input: { stage: "contacted" } },
    ],
  },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "call-1",
        toolName: "update_lead_state",
        output: { type: "text", value: "ok" },
      },
    ],
  },
  { role: "assistant", content: [{ type: "text", text: "Combinado, te espero amanhã às 10h." }] },
  { role: "user", content: "Feche o turno no formato pedido." },
];

type Parte = { type: string; text?: string };
const textosVazios = (mensagens: ModelMessage[]) =>
  mensagens.flatMap((m) =>
    typeof m.content === "string"
      ? m.content.trim() === ""
        ? [m.role]
        : []
      : (m.content as Parte[]).filter((p) => p.type === "text" && (p.text ?? "").trim() === "").map(() => m.role),
  );

describe("semBlocosDeTextoVazios — o que sai e o que fica", () => {
  it("⭐ tira a parte de texto vazia e mantém a chamada de ferramenta ao lado dela", () => {
    const saida = semBlocosDeTextoVazios(FITA_DA_OPENAI);
    expect(textosVazios(saida)).toEqual([]);
    expect(saida).toHaveLength(FITA_DA_OPENAI.length);
    expect(saida[1]).toEqual({
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "call-1", toolName: "update_lead_state", input: { stage: "contacted" } }],
    });
    // O resultado da ferramenta e as falas com texto passam intactos.
    expect(saida[2]).toBe(FITA_DA_OPENAI[2]);
    expect(saida[3]).toBe(FITA_DA_OPENAI[3]);
  });

  it("texto só de espaços também sai — a Anthropic recusa do mesmo jeito", () => {
    const saida = semBlocosDeTextoVazios([
      { role: "user", content: "oi" },
      { role: "assistant", content: [{ type: "text", text: "  \n " }, { type: "text", text: "Olá!" }] },
    ]);
    expect(saida[1]).toEqual({ role: "assistant", content: [{ type: "text", text: "Olá!" }] });
  });

  it("a mensagem que fica sem parte nenhuma sai inteira (mensagem vazia é a mesma recusa)", () => {
    const saida = semBlocosDeTextoVazios([
      { role: "user", content: "oi" },
      { role: "assistant", content: [{ type: "text", text: "" }] },
      { role: "assistant", content: "" },
      { role: "user", content: "e aí?" },
    ]);
    expect(saida).toEqual([
      { role: "user", content: "oi" },
      { role: "user", content: "e aí?" },
    ]);
  });

  it("sem nada a tirar, devolve o MESMO array", () => {
    const limpa: ModelMessage[] = [
      { role: "user", content: "oi" },
      { role: "assistant", content: [{ type: "text", text: "Olá!" }] },
    ];
    expect(semBlocosDeTextoVazios(limpa)).toBe(limpa);
  });

  it("mensagem de sistema não é tocada", () => {
    const comSistema: ModelMessage[] = [
      { role: "system", content: "" },
      { role: "user", content: "oi" },
    ];
    expect(semBlocosDeTextoVazios(comSistema)).toBe(comSistema);
  });
});

function poolDaAnthropic() {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("settings->'llm'")) {
      return {
        rows: [
          {
            llm: {
              provider: "anthropic",
              default_model: "claude-haiku-5-5",
              params: {},
              enabled_models: [],
              monthly_budget_cents: null,
            },
          },
        ],
      };
    }
    if (sql.includes("insert into llm_calls")) return { rows: [{ id: "call-x" }] };
    return { rows: [] };
  });
  return { query } as never;
}

const registryDaAnthropic = {
  anthropic: () => ({
    specificationVersion: "v3",
    provider: "anthropic.messages",
    modelId: "claude-haiku-5-5",
    doGenerate: async () => {
      throw new Error("SENTINELA: o dublê do generateText não foi usado");
    },
    doStream: async () => {
      throw new Error("SENTINELA: stream fora do dublê");
    },
  }),
} as never;

describe("o seam não manda bloco de texto vazio ao provedor", () => {
  it("⭐ a fita de um turno da OpenAI chega ao fechamento na Anthropic sem o texto vazio", async () => {
    vi.mocked(generateText).mockResolvedValue({
      text: '{"rolling_summary":"agendou"}',
      usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, inputTokenDetails: { cacheReadTokens: 0, cacheWriteTokens: 0 } },
      response: { id: "resp-1", modelId: "claude-haiku-5-5" },
      steps: [{ usage: { raw: { input_tokens: 100 } } }],
      responseMessages: [],
      toolCalls: [],
      finishReason: "stop",
    } as never);

    await runModelCall(
      poolDaAnthropic(),
      { anthropicApiKey: "chave-ant-de-teste", cacheTtl: "1h" },
      { tenantId: ORG, purpose: "checkpoint", messages: FITA_DA_OPENAI },
      { registry: registryDaAnthropic },
    );

    const enviado = vi.mocked(generateText).mock.calls[0]?.[0] as { messages: ModelMessage[] };
    expect(textosVazios(enviado.messages)).toEqual([]);
    // A chamada de ferramenta e o resultado dela seguem no pedido: só o vazio saiu.
    expect(enviado.messages).toHaveLength(FITA_DA_OPENAI.length);
    expect(JSON.stringify(enviado.messages)).toContain('"toolCallId":"call-1"');
  });

  it("o ramo da assinatura (stream) recebe a mesma fita sem o texto vazio", async () => {
    vi.mocked(streamText).mockReturnValue({
      text: Promise.resolve("ok"),
      usage: Promise.resolve({
        inputTokens: 42,
        outputTokens: 7,
        totalTokens: 49,
        inputTokenDetails: { cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
      response: Promise.resolve({ id: "resp-2", modelId: "gpt-5.6-luna" }),
      steps: Promise.resolve([]),
      responseMessages: Promise.resolve([]),
      toolCalls: Promise.resolve([]),
    } as never);
    const pool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("settings->'llm'")) {
          return {
            rows: [
              {
                llm: {
                  provider: "openai-assinatura",
                  default_model: "gpt-5.6-luna",
                  params: {},
                  enabled_models: [],
                  monthly_budget_cents: null,
                },
              },
            ],
          };
        }
        if (sql.includes("insert into llm_calls")) return { rows: [{ id: "call-y" }] };
        return { rows: [] };
      }),
    } as never;
    const registryDaAssinatura = {
      "openai-assinatura": () => ({
        specificationVersion: "v3",
        provider: "openai-assinatura",
        modelId: "gpt-5.6-luna",
        doGenerate: async () => {
          throw new Error("SENTINELA: o ramo da assinatura usou generateText");
        },
        doStream: async () => {
          throw new Error("SENTINELA: o stream foi consumido fora do dublê");
        },
      }),
    } as never;

    await runModelCall(
      pool,
      { anthropicApiKey: "chave-ant-de-teste", openaiApiKey: "chave-openai-de-teste", cacheTtl: "1h" },
      { tenantId: ORG, purpose: "agent_preview", messages: FITA_DA_OPENAI },
      { registry: registryDaAssinatura },
    );

    // A identidade do caminho: só prova alguma coisa se o stream respondeu.
    expect(vi.mocked(streamText)).toHaveBeenCalledTimes(1);
    const enviado = vi.mocked(streamText).mock.calls[0]?.[0] as { messages: ModelMessage[] };
    expect(textosVazios(enviado.messages)).toEqual([]);
    expect(enviado.messages).toHaveLength(FITA_DA_OPENAI.length);
  });
});
