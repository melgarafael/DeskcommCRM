import { describe, expect, it } from "vitest";

import { calcularMargem, formatarPontosBase, type ItemParaMargem } from "./margem";
import { calcularTotal } from "./total";

const PRODUTO = "33333333-3333-4333-8333-333333333333";

function item(over: Partial<ItemParaMargem> = {}): ItemParaMargem {
  return {
    product_id: PRODUTO,
    quantidade: 1,
    preco_unitario_cents: 10000,
    desconto_cents: 0,
    custo_unitario_cents: 6000,
    ...over,
  };
}

// Os valores esperados foram calculados à mão, não com a função:
// margem = (receita − custo) ÷ receita, receita depois do desconto do item.
describe("calcularMargem", () => {
  it("2 × R$ 100 com custo de R$ 60: receita 20000, custo 12000, margem 8000 (40%)", () => {
    const m = calcularMargem([item({ quantidade: 2 })]);
    expect(m).toEqual({
      receitaTotalCents: 20000,
      receitaComCustoCents: 20000,
      custoCents: 12000,
      margemCents: 8000,
      margemPontosBase: 4000,
      itensComCusto: 1,
      itensSemCusto: 0,
      foraDaConta: { outraMoeda: 0, semCusto: 0, semPreco: 0 },
    });
  });

  it("o desconto do item sai da receita: R$ 50 de desconto dá 15000 / 12000 / 3000 (20%)", () => {
    const m = calcularMargem([item({ quantidade: 2, desconto_cents: 5000 })]);
    expect(m.receitaTotalCents).toBe(15000);
    expect(m.receitaComCustoCents).toBe(15000);
    expect(m.custoCents).toBe(12000);
    expect(m.margemCents).toBe(3000);
    expect(m.margemPontosBase).toBe(2000);
  });

  it("produto sem custo cadastrado deixa a margem parcial, só sobre os itens com custo", () => {
    const m = calcularMargem([
      item({ quantidade: 2 }),
      item({ preco_unitario_cents: 10000, custo_unitario_cents: null }),
    ]);
    expect(m.itensSemCusto).toBe(1);
    expect(m.itensComCusto).toBe(1);
    expect(m.receitaTotalCents).toBe(30000);
    expect(m.receitaComCustoCents).toBe(20000);
    expect(m.custoCents).toBe(12000);
    expect(m.margemPontosBase).toBe(4000);
  });

  it("item à mão nunca tem custo conhecido, mesmo com preço", () => {
    const m = calcularMargem([
      item({ quantidade: 2 }),
      item({ product_id: null, preco_unitario_cents: 10000, custo_unitario_cents: null }),
    ]);
    expect(m.itensSemCusto).toBe(1);
    // Contar o custo que falta como zero daria 30000 − 12000 = 18000 (60%).
    expect(m.margemCents).toBe(8000);
    expect(m.margemPontosBase).toBe(4000);
  });

  it("só itens sem custo: margem sem base, nunca 100%", () => {
    const m = calcularMargem([item({ custo_unitario_cents: null }), item({ product_id: null, custo_unitario_cents: null })]);
    expect(m.itensComCusto).toBe(0);
    expect(m.itensSemCusto).toBe(2);
    expect(m.receitaTotalCents).toBe(20000);
    expect(m.margemPontosBase).toBeNull();
    expect(m.margemCents).toBe(0);
  });

  it("custo zero é custo conhecido (brinde), diferente de custo ausente", () => {
    const m = calcularMargem([item({ custo_unitario_cents: 0 })]);
    expect(m.itensSemCusto).toBe(0);
    expect(m.custoCents).toBe(0);
    expect(m.margemPontosBase).toBe(10000);
  });

  it("desconto igual ao preço: receita 0 e percentual indefinido (null), nunca NaN ou infinito", () => {
    const m = calcularMargem([item({ desconto_cents: 10000 })]);
    expect(m.receitaComCustoCents).toBe(0);
    expect(m.custoCents).toBe(6000);
    expect(m.margemCents).toBe(-6000);
    expect(m.margemPontosBase).toBeNull();
  });

  it("desconto maior que o preço trava a receita do item em zero, como no total", () => {
    const m = calcularMargem([item({ desconto_cents: 15000 })]);
    expect(m.receitaTotalCents).toBe(0);
    expect(m.receitaComCustoCents).toBe(0);
    expect(m.margemCents).toBe(-6000);
    expect(m.margemPontosBase).toBeNull();
  });

  it("margem negativa aparece negativa: vende a R$ 100 o que custa R$ 125", () => {
    const m = calcularMargem([item({ custo_unitario_cents: 12500 })]);
    expect(m.margemCents).toBe(-2500);
    expect(m.margemPontosBase).toBe(-2500);
  });

  it("item 'a definir' (sem preço) fica fora da receita e conta como sem custo", () => {
    const m = calcularMargem([item(), item({ product_id: null, preco_unitario_cents: null, custo_unitario_cents: null })]);
    expect(m.receitaTotalCents).toBe(10000);
    expect(m.itensSemCusto).toBe(1);
    expect(m.margemPontosBase).toBe(4000);
  });

  it("quantidade fracionária arredonda o custo para centavos inteiros", () => {
    const m = calcularMargem([item({ quantidade: 1.5, preco_unitario_cents: 1000, custo_unitario_cents: 333 })]);
    // 1,5 × 333 = 499,5 → 500; 1,5 × 1000 = 1500.
    expect(m.custoCents).toBe(500);
    expect(m.margemCents).toBe(1000);
    expect(Number.isInteger(m.custoCents)).toBe(true);
    expect(m.margemPontosBase).toBe(6667);
  });

  it("a receita total é a mesma do calcularTotal", () => {
    const itens = [
      item({ quantidade: 2, desconto_cents: 5000 }),
      item({ product_id: null, preco_unitario_cents: 4990, custo_unitario_cents: null }),
      item({ desconto_cents: 20000 }),
      item({ product_id: null, preco_unitario_cents: null, custo_unitario_cents: null }),
    ];
    const total = calcularTotal(itens);
    expect(total).toBe(15000 + 4990);
    expect(calcularMargem(itens).receitaTotalCents).toBe(total);
  });
});

describe("calcularMargem — por que cada item ficou fora da conta", () => {
  it("produto sem custo cadastrado e item à mão: sem custo", () => {
    const m = calcularMargem([
      item(),
      item({ custo_unitario_cents: null }),
      item({ product_id: null, custo_unitario_cents: null }),
    ]);
    expect(m.foraDaConta).toEqual({ outraMoeda: 0, semCusto: 2, semPreco: 0 });
  });

  it("produto com custo e preço 'a definir': o que falta é o preço, não o custo", () => {
    const m = calcularMargem([item(), item({ preco_unitario_cents: null })]);
    expect(m.foraDaConta).toEqual({ outraMoeda: 0, semCusto: 0, semPreco: 1 });
    // A conta em si não muda: só o item com preço entra. 10000 − 6000 = 4000 (40%).
    expect(m.itensSemCusto).toBe(1);
    expect(m.margemCents).toBe(4000);
    expect(m.margemPontosBase).toBe(4000);
  });

  it("produto em outra moeda: o motivo é a moeda, mesmo sem preço", () => {
    const m = calcularMargem([
      item(),
      item({ custo_unitario_cents: null, custo_em_outra_moeda: true }),
      item({ custo_unitario_cents: null, preco_unitario_cents: null, custo_em_outra_moeda: true }),
    ]);
    expect(m.foraDaConta).toEqual({ outraMoeda: 2, semCusto: 0, semPreco: 0 });
    expect(m.margemPontosBase).toBe(4000);
  });

  it("sem preço E sem custo conta como sem custo: dar preço não traria o item para a conta", () => {
    const m = calcularMargem([item({ preco_unitario_cents: null, custo_unitario_cents: null })]);
    expect(m.foraDaConta).toEqual({ outraMoeda: 0, semCusto: 1, semPreco: 0 });
  });

  it("motivos misturados: um motivo por item, e a soma é o total fora da conta", () => {
    // Entram: 2 × R$ 100 com custo R$ 60 (receita 20000, custo 12000).
    // Fora: 1 à mão, 1 sem custo, 2 'a definir' com custo, 1 em dólar.
    const m = calcularMargem([
      item({ quantidade: 2 }),
      item({ product_id: null, custo_unitario_cents: null }),
      item({ custo_unitario_cents: null }),
      item({ preco_unitario_cents: null }),
      item({ preco_unitario_cents: null, custo_unitario_cents: 0 }),
      item({ custo_unitario_cents: null, custo_em_outra_moeda: true }),
    ]);
    expect(m.foraDaConta).toEqual({ outraMoeda: 1, semCusto: 2, semPreco: 2 });
    expect(m.itensComCusto).toBe(1);
    expect(m.itensSemCusto).toBe(5);
    expect(m.receitaComCustoCents).toBe(20000);
    expect(m.custoCents).toBe(12000);
    expect(m.margemPontosBase).toBe(4000);
  });

  it("todos com custo: nada fora da conta", () => {
    expect(calcularMargem([item(), item({ custo_unitario_cents: 0 })]).foraDaConta).toEqual({
      outraMoeda: 0,
      semCusto: 0,
      semPreco: 0,
    });
  });
});

describe("formatarPontosBase", () => {
  it.each([
    [4000, ",", "40,0%"],
    [2000, ".", "20.0%"],
    [-2500, ",", "-25,0%"],
    [6667, ",", "66,7%"],
    [9999, ",", "100,0%"],
    [0, ",", "0,0%"],
    [-4, ",", "0,0%"],
  ])("%i pontos-base com '%s' → %s", (pb, sep, esperado) => {
    expect(formatarPontosBase(pb, sep)).toBe(esperado);
  });
});
