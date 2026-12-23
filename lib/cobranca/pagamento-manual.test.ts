import { describe, expect, it } from "vitest";

import { diaDoPagamento, periodoDoPagamento, somarMeses } from "./pagamento-manual";

/**
 * A CONTA DO PAGAMENTO MANUAL (issue #5430): mês e ano andam no calendário, e
 * renovar antes do vencimento não perde dia.
 */
const dia = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("somarMeses — calendário, não 30 dias", () => {
  it("31/01 + 1 mês = 28/02 (ou 29/02 em ano bissexto)", () => {
    expect(somarMeses(dia("2026-01-31"), 1).toISOString()).toBe("2026-02-28T00:00:00.000Z");
    expect(somarMeses(dia("2028-01-31"), 1).toISOString()).toBe("2028-02-29T00:00:00.000Z");
  });

  it("ano bissexto: 29/02 + 1 ano = 28/02", () => {
    expect(somarMeses(dia("2028-02-29"), 12).toISOString()).toBe("2029-02-28T00:00:00.000Z");
  });

  it("preserva a hora do vencimento atual", () => {
    expect(somarMeses(new Date("2026-11-15T12:34:56.000Z"), 1).toISOString()).toBe("2026-12-15T12:34:56.000Z");
  });
});

describe("periodoDoPagamento — o que o pagamento manual compra", () => {
  it("mensal sem vencimento em aberto: um mês a partir do dia pago", () => {
    expect(periodoDoPagamento(dia("2026-03-10"), null, "mes")).toEqual({
      inicio: dia("2026-03-10"),
      fim: dia("2026-04-10"),
    });
  });

  it("anual: doze meses, e o plano anual cabe (o teto de 60 dias não vale aqui)", () => {
    const p = periodoDoPagamento(dia("2026-03-10"), null, "ano");
    expect(p?.fim.toISOString()).toBe("2027-03-10T00:00:00.000Z");
  });

  it("⭐ renovação antecipada começa no vencimento atual, não no dia do pagamento", () => {
    const p = periodoDoPagamento(dia("2026-03-10"), new Date("2026-04-10T00:00:00.000Z"), "mes");
    expect(p).toEqual({ inicio: new Date("2026-04-10T00:00:00.000Z"), fim: dia("2026-05-10") });
  });

  it("vencimento já passado não encurta o período: começa no dia pago", () => {
    const p = periodoDoPagamento(dia("2026-03-10"), new Date("2026-02-01T00:00:00.000Z"), "mes");
    expect(p).toEqual({ inicio: dia("2026-03-10"), fim: dia("2026-04-10") });
  });

  it("intervalo fora de mes|ano → null (a rota recusa)", () => {
    expect(periodoDoPagamento(dia("2026-03-10"), null, "semana")).toBeNull();
  });
});

describe("diaDoPagamento — YYYY-MM-DD estrito", () => {
  it("aceita um dia real", () => {
    expect(diaDoPagamento("2026-03-10")?.toISOString()).toBe("2026-03-10T00:00:00.000Z");
  });

  it.each([["2026-03-32"], ["2026-02-31"], ["10/03/2026"], ["2026-3-1"], [""]])("%s → null", (texto) => {
    expect(diaDoPagamento(texto)).toBeNull();
  });
});
