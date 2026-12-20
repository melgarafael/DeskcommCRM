/**
 * A comissão de indicação da INSTALAÇÃO (#6442, saída 1).
 *
 * O que este arquivo prende:
 *   - sem valor gravado (ou com valor inválido), vale o padrão de 20% — 2000 bps;
 *   - gravar 15 persiste a chave em `platform_config` e a leitura seguinte
 *     devolve 15% / 1500 bps;
 *   - só vale o que a TELA gravou: o mesmo nome no `.env` não muda a comissão;
 *   - banco mudo ou gravação recusada degradam para o padrão / `false`, nunca
 *     para um percentual inventado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const CHAVE = "COBRANCA_COMISSAO_INDICACAO_PERCENTUAL";

const { valores, banco } = vi.hoisted(() => ({
  valores: new Map<string, { valor: string | null; fonte: "banco" | "ambiente" | "ausente" }>(),
  banco: { falharEscrita: false, gravacoes: [] as Array<{ chave: string; valor: string; ator: string | null }> },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/instalacao/config", () => ({
  valorDaInstalacao: async (chave: string) => valores.get(chave) ?? { valor: null, fonte: "ausente" },
  gravarPelaTela: async (
    chave: string,
    valor: string,
    opcoes: { ehSegredo: boolean; ator: string | null },
  ) => {
    if (banco.falharEscrita) return { ok: false, motivo: "banco_recusou", detalhe: "fora do ar" };
    banco.gravacoes.push({ chave, valor, ator: opcoes.ator });
    valores.set(chave, { valor, fonte: "banco" });
    return { ok: true };
  },
}));

import {
  bpsDoPercentual,
  gravarPercentualDeIndicacao,
  lerPercentualDeIndicacao,
  percentualDeIndicacaoValido,
} from "./percentual-de-comissao";

const doBanco = (valor: string) => ({ valor, fonte: "banco" as const });

beforeEach(() => {
  valores.clear();
  banco.falharEscrita = false;
  banco.gravacoes = [];
});

describe("percentual de comissão de indicação — o padrão é 20%", () => {
  it("⭐ instalação sem a chave em platform_config vale 20% (2000 bps)", async () => {
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 20, bps: 2000 });
  });

  it("⭐ valor inválido gravado à mão (fora da faixa, fração, texto, vazio) volta a 20%", async () => {
    for (const invalido of ["101", "-1", "12.5", "quinze", "", " 15", "1e1"]) {
      valores.set(CHAVE, doBanco(invalido));
      expect(await lerPercentualDeIndicacao(), JSON.stringify(invalido)).toEqual({ percentual: 20, bps: 2000 });
    }
  });

  it("⭐ o mesmo nome no .env não vale: só a tela muda a comissão", async () => {
    valores.set(CHAVE, { valor: "15", fonte: "ambiente" });
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 20, bps: 2000 });
  });

  it("banco mudo na leitura: 20%, nunca um número inventado", async () => {
    // `valorDaInstalacao` com o banco fora do ar cai no `.env` ou em `ausente`.
    valores.set(CHAVE, { valor: null, fonte: "ausente" });
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 20, bps: 2000 });
  });

  it("converte percentual em bps (inteiro 0..100) e recusa o resto", () => {
    expect(percentualDeIndicacaoValido(0)).toBe(0);
    expect(percentualDeIndicacaoValido(100)).toBe(100);
    expect(percentualDeIndicacaoValido(15)).toBe(15);
    expect(percentualDeIndicacaoValido(101)).toBeNull();
    expect(percentualDeIndicacaoValido("15")).toBeNull();
    expect(bpsDoPercentual(15)).toBe(1500);
    expect(bpsDoPercentual(0)).toBe(0);
    expect(bpsDoPercentual(null)).toBe(2000);
  });
});

describe("gravar 15 e recarregar mostra 15 (1500 bps)", () => {
  it("⭐ a gravação vai para a chave da cobrança e a leitura seguinte devolve 15%", async () => {
    expect(await gravarPercentualDeIndicacao(15, "ator-1")).toBe(true);

    expect(banco.gravacoes).toEqual([{ chave: CHAVE, valor: "15", ator: "ator-1" }]);
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 15, bps: 1500 });
  });

  it("grava 0% de verdade (a faixa aceita 0), e a leitura devolve 0 bps", async () => {
    expect(await gravarPercentualDeIndicacao(0, "ator-1")).toBe(true);
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 0, bps: 0 });
  });

  it("valor inválido na escrita é recusado sem gravar", async () => {
    valores.set(CHAVE, doBanco("20"));
    expect(await gravarPercentualDeIndicacao(101, "ator-1")).toBe(false);
    expect(await gravarPercentualDeIndicacao(-1, "ator-1")).toBe(false);
    expect(await gravarPercentualDeIndicacao(12.5, "ator-1")).toBe(false);
    expect(banco.gravacoes).toEqual([]);
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 20, bps: 2000 });
  });

  it("gravação recusada pelo banco devolve false e não muda o valor", async () => {
    valores.set(CHAVE, doBanco("20"));
    banco.falharEscrita = true;
    expect(await gravarPercentualDeIndicacao(15, "ator-1")).toBe(false);
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 20, bps: 2000 });
  });
});
