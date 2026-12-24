/**
 * ЄДРПОУ (8 dígitos) e РНОКПП (10 dígitos): os dígitos de controle da Ucrânia.
 *
 * Vetores: os exemplos do python-stdnum (`32855961`, `1759013776`) e códigos
 * calculados pelo mesmo algoritmo para cobrir os dois jogos de pesos e a
 * segunda passada (quando a primeira soma dá resto 10).
 */
import { describe, expect, it } from "vitest";

import { isValidEdrpou, isValidRnokpp } from "@/lib/legal/documentos-ua";

describe("isValidEdrpou", () => {
  it.each([
    ["32855961", "pesos 7,1..6 (código começado em 3)"],
    ["00032129", "pesos 1..7, com zeros à esquerda"],
    ["10012338", "pesos 1..7, segunda passada"],
    ["10204130", "segunda passada que também dá 10: controle 0"],
    ["30088311", "pesos alternativos, segunda passada"],
    ["30069130", "pesos alternativos, 10 duas vezes"],
  ])("aceita %s (%s)", (codigo) => {
    expect(isValidEdrpou(codigo)).toBe(true);
  });

  it.each(["32855968", "3285596", "328559610", "3285596A", "", "1759013776"])("recusa %j", (v) => {
    expect(isValidEdrpou(v)).toBe(false);
  });

  it("tolera espaços, não texto em volta", () => {
    expect(isValidEdrpou(" 3285 5961 ")).toBe(true);
    expect(isValidEdrpou("ЄДРПОУ 32855961")).toBe(false);
  });
});

describe("isValidRnokpp", () => {
  it.each(["1759013776", "1010101015"])("aceita %s", (codigo) => {
    expect(isValidRnokpp(codigo)).toBe(true);
  });

  it.each(["1759013770", "175901377", "17590137760", "175901377A", "0000000000", "32855961", ""])(
    "recusa %j",
    (v) => {
      expect(isValidRnokpp(v)).toBe(false);
    },
  );
});
