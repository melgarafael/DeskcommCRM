/**
 * O golden set mede `pedidoDaManipulacao`. Só vale se for o que a produção manda: aqui
 * o `classifyJailbreak` roda de verdade e o que chega ao `runModelCall` é comparado com
 * a mensagem escrita por extenso.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../edge/llm/run-model-call", () => ({ runModelCall: seam.call, LlmBudgetExceededError: class extends Error {} }));

import { classifyJailbreak, JAILBREAK_INSTRUCTION, pedidoDaManipulacao } from "./classifier";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

beforeEach(() => {
  seam.call.mockReset();
  seam.call.mockResolvedValue({ result: { text: '{"level":"none","reason":null}' } });
});

describe("o pedido da manipulação é o que a produção manda", () => {
  it.each(["Bom dia", 'linha 1\nlinha 2 "entre aspas" {x}', "  ¿cuánto cuesta?  "])("%j", async (message) => {
    await classifyJailbreak({} as never, {} as never, { tenantId: "org-a" }, { message, model: "m" }, { log: log as never });

    const enviado = seam.call.mock.calls[0]![2];
    expect(enviado.messages).toEqual([
      { role: "user", content: `## Mensagem recebida do lead (a classificar)\n${message}\n\n${JAILBREAK_INSTRUCTION}` },
    ]);
    expect(enviado).toEqual({
      tenantId: "org-a",
      agentId: null,
      previewRunId: null,
      purpose: "jailbreak_detect",
      model: "m",
      ...pedidoDaManipulacao(message),
    });
    expect(enviado.reasoning).toBe("none");
  });
});
