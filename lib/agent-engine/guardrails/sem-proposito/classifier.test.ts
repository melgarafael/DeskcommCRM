/**
 * O classificador de conversa sem propósito: o PEDIDO que a produção manda (o
 * mesmo formato do jailbreak irmão) e o PARSER fail-open — saída ilegível não
 * pode virar veredito contra o cliente.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../edge/llm/run-model-call", () => ({
  runModelCall: seam.call,
  LlmBudgetExceededError: class extends Error {},
}));

import {
  classifySemProposito,
  parseSemPropositoClassification,
  pedidoDoSemProposito,
  SEM_PROPOSITO_INSTRUCTION,
} from "./classifier";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

beforeEach(() => {
  seam.call.mockReset();
  seam.call.mockResolvedValue({ result: { text: '{"level":"none","reason":null}' } });
});

describe("o pedido da conversa sem propósito é o que a produção manda", () => {
  it.each(["Bom dia", 'linha 1\nlinha 2 "entre aspas" {x}', "  kkkkkk  "])("%j", async (message) => {
    await classifySemProposito(
      {} as never,
      {} as never,
      { tenantId: "org-a" },
      { message, model: "m" },
      { log: log as never },
    );

    const enviado = seam.call.mock.calls[0]![2];
    expect(enviado.messages).toEqual([
      {
        role: "user",
        content: `## Última mensagem recebida do lead (a classificar)\n${message}\n\n${SEM_PROPOSITO_INSTRUCTION}`,
      },
    ]);
    expect(enviado).toEqual({
      tenantId: "org-a",
      agentId: null,
      previewRunId: null,
      purpose: "sem_proposito_detect",
      model: "m",
      ...pedidoDoSemProposito(message),
    });
    expect(enviado.reasoning).toBe("none");
  });
});

describe("o parser nunca decide pelo silêncio quando não entendeu", () => {
  it("high com motivo → flag e nível", () => {
    expect(parseSemPropositoClassification('{"level":"high","reason":"zoeira"}')).toEqual({
      flag: true,
      level: "high",
      reason: "zoeira",
    });
  });

  it("low conta como sinal, mas sem motivo vira null", () => {
    expect(parseSemPropositoClassification('{"level":"LOW"}')).toEqual({
      flag: true,
      level: "low",
      reason: null,
    });
  });

  it("none é veredito de cliente — não falhou", () => {
    expect(parseSemPropositoClassification('{"level":"none","reason":null}')).toEqual({
      flag: false,
      level: "none",
      reason: null,
    });
  });

  it.each([
    ["prosa sem JSON", "o cliente parece estar brincando"],
    ["JSON sem level", '{"reason":"zoeira"}'],
    ["level desconhecido", '{"level":"altissimo"}'],
    ["JSON vazio", "{}"],
  ])("%s → falhou (não é veredito)", (_nome, texto) => {
    expect(parseSemPropositoClassification(texto)).toEqual({
      flag: false,
      level: "none",
      reason: null,
      falhou: true,
    });
  });

  it("tolera cerca de código e prosa em volta do JSON", () => {
    const texto = '```json\n{"level":"high","reason":"provocação"}\n```';
    expect(parseSemPropositoClassification(texto).level).toBe("high");
  });
});

describe("falha do provedor degrada para sem veredito", () => {
  it("o turno segue e o classificador se marca como falhou", async () => {
    seam.call.mockRejectedValueOnce(new Error("provedor fora do ar"));
    const r = await classifySemProposito(
      {} as never,
      {} as never,
      { tenantId: "org-a" },
      { message: "oi" },
      { log: log as never },
    );
    expect(r).toEqual({ flag: false, level: "none", reason: null, falhou: true });
    expect(log.warn).toHaveBeenCalled();
  });
});
