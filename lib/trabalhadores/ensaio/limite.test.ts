import { generateText } from "ai";
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { costCentsComDegrau } from "@/lib/agent-engine/edge/llm/pricing";
import { createFakeRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";

import { TETOS_DO_ENSAIO } from "./ensaio";
import { limitarGasto } from "./limite";

const MODELO = "claude-haiku-4-5";
const semPreco = { query: async () => ({ rows: [] }) } as unknown as pg.Pool;

/** Responde gastando tudo o que deixaram, como o pior caso. */
function fornecedor(uso: "tudo" | "nada" | "falha" = "tudo") {
  const limites: Array<number | undefined> = [];
  const registro = createFakeRegistry(async (o) => {
    limites.push(o.maxOutputTokens);
    if (uso === "falha") throw new Error("fora do ar");
    const saida = uso === "tudo" ? o.maxOutputTokens! : undefined;
    const entrada = uso === "tudo" ? 1500 : undefined;
    return {
      content: [{ type: "text", text: "ok" }], finishReason: { unified: "stop", raw: undefined }, warnings: [],
      usage: {
        inputTokens: { total: entrada, noCache: entrada, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: saida, text: saida, reasoning: undefined },
      },
    };
  });
  return { limites, registro };
}
const chamar = (registro: ReturnType<typeof createFakeRegistry>, modelo = MODELO, maxOutputTokens: number | undefined = 100_000, texto = "Vocês entregam?") =>
  generateText({ model: registro.anthropic!("chave-ficticia", modelo), prompt: texto, maxOutputTokens, maxRetries: 0 });
const microdolares = (saida: number) => costCentsComDegrau(MODELO, { inputTokens: 1500, outputTokens: saida, cacheReadTokens: 0, cacheWriteTokens: 0 })! * 10_000;

describe("limitarGasto", () => {
  it("a chamada leva o limite de saída que cabe, e o gasto não passa do teto", async () => {
    const { limites, registro } = fornecedor();
    const limite = limitarGasto(semPreco, 50_000);
    await chamar(limite.envolver(registro));
    expect(limites[0]).toBeLessThan(10_000);
    expect(limites[0]).toBeGreaterThan(5_000);
    expect(microdolares(limites[0]!)).toBeLessThanOrEqual(50_000);
    expect(limite.gasto()).toBeLessThanOrEqual(50_000);
    expect(limite.gasto()).toBe(Math.ceil(microdolares(limites[0]!)));
  });

  it("pedido menor que o que resta sai como veio", async () => {
    const { limites, registro } = fornecedor();
    await chamar(limitarGasto(semPreco, 250_000).envolver(registro), MODELO, 200);
    expect(limites).toEqual([200]);
  });

  it("várias chamadas dividem o mesmo teto, e a que não cabe não sai", async () => {
    const { limites, registro } = fornecedor();
    const limite = limitarGasto(semPreco, 30_000);
    const dentro = limite.envolver(registro);
    const feitas = await Promise.allSettled(Array.from({ length: 6 }, () => chamar(dentro, MODELO, 2_000)));
    expect(feitas.filter((f) => f.status === "rejected").length).toBeGreaterThan(0);
    expect(limites.length).toBeLessThan(6);
    expect(limites.reduce<number>((soma, s) => soma + microdolares(s!), 0)).toBeLessThanOrEqual(30_000);
    expect(limite.gasto()).toBeLessThanOrEqual(30_000);
    expect(limite.recusou()).toBe(true);
  });

  it("entrada grande demais para o teto não sai", async () => {
    const { limites, registro } = fornecedor();
    const limite = limitarGasto(semPreco, 50_000);
    await expect(chamar(limite.envolver(registro), MODELO, 500, "a".repeat(200_000))).rejects.toThrow("limite_de_custo");
    expect([limites, limite.gasto(), limite.recusou()]).toEqual([[], 0, true]);
  });

  it("a comparação com conversa longa e documentos cabe na reserva, em modelo caro", async () => {
    const { limites, registro } = fornecedor("nada");
    const pedido = "ação ".repeat((12 * 500 + 2 * 500 + 2_000 + TETOS_DO_ENSAIO.letrasDosDocumentos) / 5);
    await chamar(limitarGasto(semPreco, TETOS_DO_ENSAIO.reservaDaComparacao).envolver(registro), "claude-opus-5", 200, pedido);
    expect(limites).toEqual([200]);
  });

  it("texto denso cabe no teto mesmo valendo um token por byte", async () => {
    const { limites, registro } = fornecedor("falha");
    const limite = limitarGasto(semPreco, 90_000);
    await chamar(limite.envolver(registro), MODELO, 100_000, "9f3a7c".repeat(5_000)).catch(() => undefined);
    const uso = { inputTokens: 30_000, outputTokens: limites[0]!, cacheReadTokens: 0, cacheWriteTokens: 30_000 };
    expect(costCentsComDegrau(MODELO, uso)! * 10_000).toBeLessThanOrEqual(90_000);
  });

  it("modelo sem preço não sai", async () => {
    const { limites, registro } = fornecedor();
    const limite = limitarGasto(semPreco, 250_000);
    await expect(chamar(limite.envolver(registro), "modelo-ficticio-sem-preco")).rejects.toThrow("sem preço");
    expect([limites, limite.recusou()]).toEqual([[], true]);
  });

  it.each(["nada", "falha"] as const)("gasto que ninguém declarou (%s) conta pelo previsto", async (uso) => {
    const { limites, registro } = fornecedor(uso);
    const limite = limitarGasto(semPreco, 50_000);
    await chamar(limite.envolver(registro), MODELO, 1_000).catch(() => undefined);
    expect(limites).toEqual([1_000]);
    expect(limite.gasto()).toBeGreaterThanOrEqual(microdolares(1_000) - microdolares(0));
    expect(limite.gasto()).toBeLessThanOrEqual(50_000);
  });

  it("sem chamada nada foi gasto; a conta passa como veio, e não declara", () => {
    const limite = limitarGasto(semPreco, 1);
    const fabrica = vi.fn(() => "modelo" as never);
    const dentro = limite.envolver({ [PROVEDOR_POR_ASSINATURA]: fabrica })[PROVEDOR_POR_ASSINATURA]!;
    expect(limite.gasto()).toBe(0);
    expect(dentro("chave-ficticia", "modelo")).toBe("modelo");
    expect(fabrica).toHaveBeenCalledWith("chave-ficticia", "modelo");
    expect(limite.gasto()).toBeNull();
  });
});
