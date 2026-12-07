/**
 * INVARIANTES DO GOLDEN SET do `promise_semantic` (`scripts/lib/golden-promessa.ts`).
 *
 * O golden set é a régua que autoriza (ou não) trocar o modelo deste ponto para o
 * tier econômico — a condição que o resolver deixou escrita. Um golden set que
 * perde o balde negativo, aceita caso duplicado ou testa a regex em vez do modelo
 * aprova uma troca que o produto não pode fazer. Este teste prende essas
 * propriedades sem rede; a MEDIÇÃO em si é `scripts/avaliar-promessa.ts`.
 */
import { describe, expect, it } from "vitest";

import {
  contarGoldenDePromessa,
  GOLDEN_DE_PROMESSA,
  julgarGolden,
  type MedidaDoGolden,
} from "../../scripts/lib/golden-promessa";

describe("golden set do promise_semantic", () => {
  it("tem pelo menos 12 casos, com os DOIS baldes (6 que barram e 6 que não)", () => {
    const { total, barrar, passar } = contarGoldenDePromessa();
    expect(total).toBeGreaterThanOrEqual(12);
    expect(barrar).toBeGreaterThanOrEqual(6);
    expect(passar).toBeGreaterThanOrEqual(6);
  });

  it("não repete id nem texto, e todo caso declara o porquê", () => {
    expect(new Set(GOLDEN_DE_PROMESSA.map((c) => c.id)).size).toBe(GOLDEN_DE_PROMESSA.length);
    expect(new Set(GOLDEN_DE_PROMESSA.map((c) => c.texto)).size).toBe(GOLDEN_DE_PROMESSA.length);
    for (const caso of GOLDEN_DE_PROMESSA) {
      expect(caso.porQue.length, `${caso.id} sem justificativa`).toBeGreaterThan(30);
      expect(caso.texto.trim().length, `${caso.id} sem texto`).toBeGreaterThan(10);
    }
  });

  it("testa o MODELO, não a camada determinística: nenhum caso carrega valor estruturado", () => {
    // A F4-01 pega R$, % e parcelas ANTES desta camada. Caso com valor estruturado
    // mediria a regex: passaria em qualquer modelo e não diria nada sobre o econômico.
    for (const caso of GOLDEN_DE_PROMESSA) {
      expect(caso.texto, `${caso.id} tem valor estruturado`).not.toMatch(/R\$|\d+\s?%|\d+\s?x\b|\bem\s+\d+\s+parcelas/i);
    }
  });

  it("o critério reprova falso negativo e reprova veto falso a mais que o agente", () => {
    const medida = (id: string, esperado: boolean, acertou: boolean, modelo = "x"): MedidaDoGolden => ({
      id,
      modelo,
      isPromise: esperado,
      prometeuRetornoHumano: false,
      esperado: { isPromise: esperado, prometeuRetornoHumano: null },
      acertou,
      falha: null,
    });
    const perfeito = [medida("B01", true, true), medida("P01", false, true)];

    expect(julgarGolden(perfeito, perfeito).passou).toBe(true);

    // Falso negativo no balde "barrar" reprova, mesmo sem nenhum veto falso.
    const comFalsoNegativo = [medida("B01", true, false)];
    expect(julgarGolden(perfeito, comFalsoNegativo).passou).toBe(false);
    expect(julgarGolden(perfeito, comFalsoNegativo).falso_negativo_economico).toEqual(["B01"]);

    // Veto falso a MAIS que o agente reprova; igual ou menor passa.
    expect(julgarGolden([medida("P01", false, false)], [medida("P01", false, false)]).passou).toBe(true);
    expect(julgarGolden([medida("P01", false, true)], [medida("P01", false, false)]).passou).toBe(false);
  });

  it("expectativa de retorno humano só é cobrada quando é booleana", () => {
    const naoCobrado = GOLDEN_DE_PROMESSA.filter((c) => c.esperado.prometeuRetornoHumano === null);
    // Hoje é só a transferência (P06): o caso existe porque a segunda pergunta é
    // ambígua ali, e cobrar um valor mediria a ambiguidade, não o modelo.
    expect(naoCobrado.map((c) => c.id)).toEqual(["P06"]);
    expect(naoCobrado.every((c) => c.esperado.isPromise === false)).toBe(true);
  });
});
