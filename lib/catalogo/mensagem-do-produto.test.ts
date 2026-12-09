import { describe, expect, it } from "vitest";
import {
  calcularNovoValorNegocio,
  formatarPrecoProduto,
  montarMensagemDoProduto,
} from "./mensagem-do-produto";

const produto = {
  nome: "Cartão de Visita 1000un",
  codigo: "CV-1000",
  descricao: "Couchê 300g com verniz localizado.",
  preco_cents: 8990,
  moeda: "BRL",
};

describe("mensagem-do-produto", () => {
  it("formata preço em centavos na moeda informada com fallback para BRL", () => {
    expect(formatarPrecoProduto(8990, "BRL", "pt-BR")).toContain("89,90");
    expect(formatarPrecoProduto(8990, "INVALIDA", "pt-BR")).toContain("89,90");
  });

  it("monta mensagem unitária e multi-quantidade com descrição", () => {
    const unitaria = montarMensagemDoProduto(produto, 1, "pt-BR");
    expect(unitaria).toContain("*Cartão de Visita 1000un* (CV-1000)");
    expect(unitaria).toContain("Preço:");
    expect(unitaria).toContain("89,90");
    expect(unitaria).toContain("Couchê 300g");

    const multipla = montarMensagemDoProduto(produto, 3, "pt-BR");
    expect(multipla).toContain("Quantidade: 3");
    expect(multipla).toContain("269,70");
  });

  it("calcula novo valor do negócio em centavos inteiros nos modos somar e substituir", () => {
    expect(calcularNovoValorNegocio(10_000, 8990, 2, "somar")).toBe(27_980);
    expect(calcularNovoValorNegocio(null, 8990, 2, "somar")).toBe(17_980);
    expect(calcularNovoValorNegocio(10_000, 8990, 2, "substituir")).toBe(17_980);
  });
});
