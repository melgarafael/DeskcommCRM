import { describe, expect, it } from "vitest";
import { conditionCheckSchema } from "./graph-schema";
import { avaliarNota, faixaDoValor, numeroDoValor } from "./condicao-por-nota";
import { evaluateCondition, type LeadFacts } from "./node-handlers";
import { CAMPOS_DA_CONDICAO, comparadoresDoCampo } from "./vocabulario";

/**
 * A nota de chance de compra como CONDIÇÃO — o que a #5355 pede.
 *
 * Três perguntas, nesta ordem: o catálogo aceita a regra? a regra decide
 * direito? e o lead SEM nota cai onde? A última é a que importa mais: antes
 * desta condição, uma regra "só para morno ou quente" levava o lead frio junto
 * porque não havia como perguntar pela nota.
 */

function lead(extra: Partial<LeadFacts> = {}): LeadFacts {
  return {
    lead_stage: "etapa-1",
    tags: [],
    steps_taken: 0,
    last_outcome: null,
    custom_fields: {},
    ...extra,
  };
}

describe("catálogo: a nota e a faixa são campos de condição", () => {
  it("aceita «nota maior ou igual a 60» e «faixa é quente»", () => {
    const nota = conditionCheckSchema.safeParse({ field: "ai_probability", op: "gte", value: 60 });
    const faixa = conditionCheckSchema.safeParse({
      field: "ai_probability_band",
      op: "eq",
      value: "quente",
    });
    expect(nota.success, JSON.stringify(nota.error?.issues)).toBe(true);
    expect(faixa.success, JSON.stringify(faixa.error?.issues)).toBe(true);
  });

  it("recusa operador que não decide nada na faixa", () => {
    const contem = conditionCheckSchema.safeParse({
      field: "ai_probability_band",
      op: "contains",
      value: "quente",
    });
    const maior = conditionCheckSchema.safeParse({ field: "ai_probability_band", op: "gte", value: "morno" });
    expect(contem.success).toBe(false);
    expect(maior.success).toBe(false);
  });

  it("os dois campos aparecem no vocabulário com operador oferecido", () => {
    expect(Object.keys(CAMPOS_DA_CONDICAO)).toEqual(
      expect.arrayContaining(["ai_probability", "ai_probability_band"]),
    );
    expect(comparadoresDoCampo("ai_probability").map((o) => o.op)).toEqual(["gte", "lte", "eq", "neq"]);
    expect(comparadoresDoCampo("ai_probability_band").map((o) => o.op)).toEqual(["eq", "neq"]);
  });
});

describe("avaliação: a faixa e o número casam com a regra", () => {
  it("faixa casa só com a faixa pedida", () => {
    expect(avaliarNota({ campo: "ai_probability_band", valorAtual: "quente", op: "eq", esperado: "quente" })).toBe(
      true,
    );
    expect(avaliarNota({ campo: "ai_probability_band", valorAtual: "frio", op: "eq", esperado: "quente" })).toBe(
      false,
    );
  });

  it("nota maior ou igual a 60 casa com 72 e não com 59", () => {
    expect(avaliarNota({ campo: "ai_probability", valorAtual: 72, op: "gte", esperado: 60 })).toBe(true);
    expect(avaliarNota({ campo: "ai_probability", valorAtual: 59, op: "gte", esperado: 60 })).toBe(false);
    // O valor da regra pode chegar como texto do formulário — "60" é 60.
    expect(avaliarNota({ campo: "ai_probability", valorAtual: 60, op: "gte", esperado: "60" })).toBe(true);
  });

  it("número e faixa fora da régua não autorizam nada", () => {
    for (const sujo of [null, undefined, "quente", 120, -1, Number.NaN]) {
      expect(numeroDoValor(sujo)).toBeNull();
    }
    for (const sujo of [null, undefined, "", "medio", "HOT"]) {
      expect(faixaDoValor(sujo)).toBeNull();
    }
    // Texto com espaço em volta é a MESMA faixa — quem gravou não digitou isso.
    expect(faixaDoValor(" quente ")).toBe("quente");
    expect(avaliarNota({ campo: "ai_probability", valorAtual: 120, op: "gte", esperado: 60 })).toBe(false);
  });
});

describe("lead SEM nota não cai no ramo do quente nem no do frio", () => {
  it("sem nota: toda comparação da nota responde false, inclusive a negação", () => {
    const semNota = lead({ ai_probability: null, ai_probability_band: null });
    const regras = [
      { field: "ai_probability" as const, op: "gte" as const, value: 60 },
      { field: "ai_probability" as const, op: "lte" as const, value: 40 },
      { field: "ai_probability" as const, op: "eq" as const, value: 0 },
      { field: "ai_probability" as const, op: "neq" as const, value: 0 },
      { field: "ai_probability_band" as const, op: "eq" as const, value: "quente" },
      // A armadilha: `null !== \"quente\"` é true. Ausência NÃO prova a negativa.
      { field: "ai_probability_band" as const, op: "neq" as const, value: "quente" },
    ];
    for (const check of regras) {
      expect(
        evaluateCondition({ combinator: "and", checks: [check] }, semNota, new Date("2026-11-28T12:00:00Z")),
        `${check.field} ${check.op} ${check.value}`,
      ).toBe(false);
    }
  });

  it("o lead frio e o quente seguem ramos diferentes — o defeito da issue", () => {
    const agora = new Date("2026-11-28T12:00:00Z");
    const soQuente = {
      combinator: "and" as const,
      checks: [{ field: "ai_probability_band" as const, op: "eq" as const, value: "quente" }],
    };
    const frio = lead({ ai_probability: 12, ai_probability_band: "frio" });
    const quente = lead({ ai_probability: 81, ai_probability_band: "quente" });
    expect(evaluateCondition(soQuente, quente, agora)).toBe(true);
    expect(evaluateCondition(soQuente, frio, agora)).toBe(false);
  });

  it("o lead pontuado 81 passa na regra «nota maior ou igual a 60»; o de 12 não", () => {
    const agora = new Date("2026-11-28T12:00:00Z");
    const regra = {
      combinator: "and" as const,
      checks: [{ field: "ai_probability" as const, op: "gte" as const, value: 60 }],
    };
    expect(evaluateCondition(regra, lead({ ai_probability: 81, ai_probability_band: "quente" }), agora)).toBe(true);
    expect(evaluateCondition(regra, lead({ ai_probability: 12, ai_probability_band: "frio" }), agora)).toBe(false);
  });
});
