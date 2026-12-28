// @vitest-environment node
import { generateText, stepCountIs, tool } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { passosDeTrabalho, recursosDaConversa } from "./recursos-da-conversa";

const uso = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const chamar = (toolName: string, input: object) => ({
  content: [
    { type: "tool-call" as const, toolName, toolCallId: toolName, input: JSON.stringify(input) },
  ],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage: uso,
  warnings: [],
});

it("o SDK anuncia só as ferramentas escolhidas da sessão, preserva o esquema e reinicia a descoberta", async () => {
  const executar = vi.fn(async ({ minutos }: { minutos: number }) => minutos);
  const espera = tool({
    inputSchema: z.object({ minutos: z.number().positive() }),
    execute: executar,
  });
  const consulta = tool({ inputSchema: z.object({}), execute: async () => true });
  const tools = recursosDaConversa({
    consultar_manual: consulta,
    propor_espera: espera,
    consultar_agenda: consulta,
    outra: consulta,
  });
  expect(espera).not.toHaveProperty("deferLoading");
  for (let turno = 0; turno < 2; turno++) {
    const listas: string[][] = [];
    const model = new MockLanguageModelV3({
      doGenerate: async ({ tools }) => {
        listas.push((tools ?? []).map((t) => t.name).sort());
        if (listas.length === 1)
          return chamar("abrir_recursos", {
            query: "consultar_agenda, propor_espera, propor_espera, indisponivel",
          });
        if (listas.length === 2) return chamar("propor_espera", { minutos: turno === 0 ? 90 : -1 });
        return {
          content: [{ type: "text", text: "fim" }],
          finishReason: { unified: "stop", raw: undefined },
          usage: uso,
          warnings: [],
        };
      },
    });
    await generateText({ model, tools, prompt: "Ajuste", stopWhen: stepCountIs(3) });
    expect(listas[0]).toEqual(["abrir_recursos", "consultar_manual"]);
    expect(listas[1]).toEqual([
      "abrir_recursos",
      "consultar_agenda",
      "consultar_manual",
      "propor_espera",
    ]);
  }
  expect(executar).toHaveBeenCalledTimes(1);
  expect(executar.mock.calls[0]?.[0]).toEqual({ minutos: 90 });
});

it("não anuncia uma revisão ausente no modo de orientação", () => {
  const consulta = tool({ inputSchema: z.object({}), execute: async () => true });
  const tools = recursosDaConversa({ consultar_agenda: consulta });
  expect(tools.abrir_recursos?.description).toContain("consultar_agenda");
  expect(tools.abrir_recursos?.description).not.toContain("propor_espera");
  const simples = { consultar_manual: consulta };
  expect(recursosDaConversa(simples)).toBe(simples);
});

it("só desconta a descoberta isolada da contagem de passos de trabalho", () => {
  const busca = { toolName: "abrir_recursos" };
  const consulta = { toolName: "consultar_implantacao" };
  expect(
    passosDeTrabalho([
      { toolCalls: [busca, busca] },
      { toolCalls: [busca, consulta] },
      { toolCalls: [consulta] },
      { toolCalls: [] },
    ]),
  ).toBe(3);
});

it("carrega as consultas da revisão apenas quando presentes na sessão e não as executa", async () => {
  const executar = vi.fn(async () => true);
  const op = tool({ inputSchema: z.object({}), execute: executar });
  const tools = recursosDaConversa({
    revisar_operacao_ia: op,
    consultar_registro_comercial: op,
    outra: op,
  });
  const listas: string[][] = [];
  const model = new MockLanguageModelV3({
    doGenerate: async ({ tools }) => {
      listas.push((tools ?? []).map((t) => t.name).sort());
      if (listas.length === 1)
        return chamar("abrir_recursos", { query: "revisar_operacao_ia, revisar_operacao_ia" });
      return {
        content: [{ type: "text", text: "fim" }],
        finishReason: { unified: "stop", raw: undefined },
        usage: uso,
        warnings: [],
      };
    },
  });
  await generateText({ model, tools, prompt: "Retorno", stopWhen: stepCountIs(2) });
  expect(listas[1]).toEqual([
    "abrir_recursos",
    "consultar_registro_comercial",
    "revisar_operacao_ia",
  ]);
  expect(executar).not.toHaveBeenCalled();
  expect(
    recursosDaConversa({ consultar_registro_comercial: op }).abrir_recursos?.description,
  ).not.toContain("revisar_operacao_ia");
});
