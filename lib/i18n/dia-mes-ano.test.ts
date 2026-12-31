import { describe, expect, it } from "vitest";

import { diaMesAno } from "./datas";

/**
 * `crm_leads.expected_close_date` é coluna `date` (`"2026-12-08"`), e o
 * `new Date("2026-12-08")` do JavaScript a lê como meia-noite UTC — que num fuso
 * a oeste (UTC-3, o do produto) é 21h do dia ANTERIOR. A tela escreveria o prazo
 * um dia antes do que o operador digitou.
 *
 * O caso 01/01 é o que denuncia: o deslize não é só estético, ele troca o ANO.
 * Por isso o teste fixa a data civil na entrada e na saída, em vez de comparar
 * com `toLocaleDateString` de um `Date` construído do mesmo jeito viciado.
 */
describe("diaMesAno · a data civil do negócio, sem deslize de fuso", () => {
  it("⭐ data `date` do banco vira dd/mm/aaaa no dia CERTO", () => {
    expect(diaMesAno("2026-12-08", "pt-BR")).toBe("08/12/2026");
  });

  it("⭐ 1º de janeiro continua 1º de janeiro — não volta para o ano anterior", () => {
    expect(diaMesAno("2026-01-01", "pt-BR")).toBe("01/01/2026");
  });

  it("31 de dezembro não avança para o ano seguinte", () => {
    expect(diaMesAno("2026-12-31", "pt-BR")).toBe("31/12/2026");
  });

  it("aceita o carimbo completo e usa só a parte do dia", () => {
    expect(diaMesAno("2026-12-08T00:00:00+00:00", "pt-BR")).toBe("08/12/2026");
  });

  it("em espanhol a ORDEM é a mesma (dia/mês/ano)", () => {
    expect(diaMesAno("2026-12-08", "es")).toBe("08/12/2026");
  });

  it("vazio, lixo e data impossível devolvem null — a tela não inventa dia", () => {
    expect(diaMesAno(null, "pt-BR")).toBeNull();
    expect(diaMesAno(undefined, "pt-BR")).toBeNull();
    expect(diaMesAno("", "pt-BR")).toBeNull();
    expect(diaMesAno("sem-data", "pt-BR")).toBeNull();
    expect(diaMesAno("2026-13-01", "pt-BR")).toBeNull();
    expect(diaMesAno("2026-02-31", "pt-BR")).toBeNull();
  });
});
