/**
 * A comissão de indicação da INSTALAÇÃO (#6442, saída 1).
 *
 * O que este arquivo prende:
 *   - sem valor gravado (ou com valor inválido), vale o padrão de 20% — 2000 bps;
 *   - gravar 15 persiste na linha única de `platform_settings` e a leitura
 *     seguinte devolve 15% / 1500 bps;
 *   - a escrita semeia a linha sem reabrir o cadastro (`signup_mode` em vigor);
 *   - banco mudo ou gravação recusada degradam para o padrão / `false`, nunca
 *     para um percentual inventado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { envMock, banco } = vi.hoisted(() => ({
  envMock: { SIGNUP_MODE: "so_convite" } as Record<string, string | undefined>,
  banco: {
    linha: null as Record<string, unknown> | null,
    falharLeitura: false,
    falharEscrita: false,
  },
}));

vi.mock("@/lib/env", () => ({ env: envMock }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela !== "platform_settings") throw new Error(`tabela inesperada: ${tabela}`);
      const leitura = {
        select: () => leitura,
        eq: () => leitura,
        abortSignal: () => leitura,
        maybeSingle: async () =>
          banco.falharLeitura
            ? { data: null, error: { code: "57014", message: "tempo esgotado" } }
            : { data: banco.linha, error: null },
      };
      return {
        ...leitura,
        upsert: async (valores: Record<string, unknown>, opcoes?: { ignoreDuplicates?: boolean }) => {
          if (opcoes?.ignoreDuplicates) {
            if (banco.falharEscrita) {
              return { error: { code: "XX000", message: "fora do ar" } };
            }
            if (banco.linha === null) {
              // O default da coluna: é ele que não pode reabrir o cadastro.
              banco.linha = { signup_mode: "aberto", ...valores };
            }
            return { error: null };
          }
          if (banco.falharEscrita) {
            return { error: { code: "XX000", message: "fora do ar" } };
          }
          banco.linha =
            banco.linha === null
              ? { signup_mode: "aberto", ...valores }
              : { ...banco.linha, ...valores };
          return { error: null };
        },
      };
    },
  }),
}));

import { esquecerModoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import {
  bpsDoPercentual,
  gravarPercentualDeIndicacao,
  lerPercentualDeIndicacao,
  percentualDeIndicacaoValido,
} from "./percentual-de-comissao";

beforeEach(() => {
  banco.linha = null;
  banco.falharLeitura = false;
  banco.falharEscrita = false;
  envMock.SIGNUP_MODE = "so_convite";
  esquecerModoDeCadastro();
});

describe("percentual de comissão de indicação — o padrão é 20%", () => {
  it("⭐ instalação sem linha em platform_settings vale 20% (2000 bps)", async () => {
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 20, bps: 2000 });
  });

  it("⭐ coluna nula (nunca configurada) também vale 20%", async () => {
    banco.linha = { signup_mode: "aberto", percentual_de_indicacao: null };
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 20, bps: 2000 });
  });

  it("⭐ valor inválido gravado à mão (fora da faixa, fração, texto) volta a 20%", async () => {
    for (const invalido of [101, -1, 12.5, "15", true, Number.NaN]) {
      banco.linha = { signup_mode: "aberto", percentual_de_indicacao: invalido };
      expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 20, bps: 2000 });
    }
  });

  it("banco mudo na leitura: 20%, nunca um número inventado", async () => {
    banco.falharLeitura = true;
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
  it("⭐ a gravação persiste a coluna na linha 1 e a leitura seguinte devolve 15%", async () => {
    expect(await gravarPercentualDeIndicacao(15, "ator-1")).toBe(true);

    expect(banco.linha).toMatchObject({
      id: 1,
      percentual_de_indicacao: 15,
      updated_by: "ator-1",
    });
    // A semente preserva o modo de cadastro em vigor — não reabre `aberto`.
    expect(banco.linha?.signup_mode).toBe("so_convite");

    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 15, bps: 1500 });
  });

  it("grava 0% de verdade (a faixa aceita 0), e a leitura devolve 0 bps", async () => {
    expect(await gravarPercentualDeIndicacao(0, "ator-1")).toBe(true);
    expect(await lerPercentualDeIndicacao()).toEqual({ percentual: 0, bps: 0 });
  });

  it("valor inválido na escrita é recusado sem tocar na linha", async () => {
    banco.linha = { signup_mode: "aberto", percentual_de_indicacao: 20 };
    expect(await gravarPercentualDeIndicacao(101, "ator-1")).toBe(false);
    expect(await gravarPercentualDeIndicacao(12.5, "ator-1")).toBe(false);
    expect(banco.linha?.percentual_de_indicacao).toBe(20);
  });

  it("gravação recusada pelo banco devolve false e não muda a linha", async () => {
    banco.linha = { signup_mode: "so_convite", percentual_de_indicacao: 20 };
    banco.falharEscrita = true;
    expect(await gravarPercentualDeIndicacao(15, "ator-1")).toBe(false);
    expect(banco.linha.percentual_de_indicacao).toBe(20);
  });
});
