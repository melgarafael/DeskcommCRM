/**
 * O id do roteador chega com VARIANTE (`:beta`, `:free`) e os dois resolvedores
 * de preço do motor precisam da mesma resposta para "qual é o modelo por trás
 * disso". A regra mora aqui, num lugar só (issue #1931).
 *
 * `:free` é a exceção que este teste trava: no catálogo da OpenRouter a variante
 * gratuita é OUTRA linha, com preço 0. Recortar o sufixo faria a chamada gratuita
 * receber a tarifa da paga — cobrar de quem não pagou (commit 455e1d7).
 */
import { describe, expect, it } from "vitest";

import { idSemVariante } from "./modelo-id";

describe("idSemVariante — o modelo por trás do sufixo do roteador", () => {
  it.each([
    ["anthropic/claude-haiku-4.5:beta", "anthropic/claude-haiku-4.5"],
    ["claude-opus-5:beta", "claude-opus-5"],
    ["openai/gpt-5.5:beta", "openai/gpt-5.5"],
    ["google/gemini-4-argon:online", "google/gemini-4-argon"],
    // `:beta:free` é variante gratuita: o `free` manda, mesmo não sendo o último.
    ["claude-sonnet-5:beta:free", null],
  ])("%s → %s", (model, esperado) => {
    expect(idSemVariante(model)).toBe(esperado);
  });

  it("id sem sufixo devolve null — nada a recortar", () => {
    expect(idSemVariante("claude-haiku-4-5")).toBeNull();
    expect(idSemVariante("anthropic/claude-haiku-4.5")).toBeNull();
    expect(idSemVariante("")).toBeNull();
    expect(idSemVariante(":beta")).toBeNull();
  });

  it("`:free` NUNCA recorta: a linha gratuita não herda o preço da paga", () => {
    expect(idSemVariante("anthropic/claude-haiku-4.5:free")).toBeNull();
    expect(idSemVariante("deepseek/deepseek-chat-v3-0324:free")).toBeNull();
  });
});
