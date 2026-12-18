// lib/propostas/margem.ts
import { calcularSubtotal, calcularTotal } from "./total";
import type { ProposalItemInput } from "./tipos";

/**
 * Um item da proposta com o custo unitário do catálogo ao lado.
 *
 * `custo_unitario_cents` é `null` quando o custo NÃO É CONHECIDO: item à mão
 * (sem `product_id`), produto sem custo cadastrado, produto que saiu do
 * catálogo ou produto em outra moeda. Zero é custo conhecido (brinde, amostra)
 * e conta como zero; `null` nunca conta como zero.
 */
export type ItemParaMargem = Pick<
  ProposalItemInput,
  "product_id" | "quantidade" | "preco_unitario_cents" | "desconto_cents"
> & { custo_unitario_cents: number | null };

export interface MargemDaProposta {
  /** O total da proposta, exatamente como `calcularTotal` o calcula. */
  receitaTotalCents: number;
  /** Receita só dos itens com custo conhecido — a base da margem. */
  receitaComCustoCents: number;
  /** Σ round(quantidade × custo unitário) dos itens com custo conhecido. */
  custoCents: number;
  /** receitaComCustoCents − custoCents. Pode ser negativa. */
  margemCents: number;
  /**
   * Margem sobre a receita, em pontos-base (4000 = 40,00%). `null` quando a
   * receita com custo é zero: a divisão não existe, e a tela não inventa 0%
   * nem 100%.
   */
  margemPontosBase: number | null;
  itensComCusto: number;
  itensSemCusto: number;
}

function custoConhecido(it: ItemParaMargem): it is ItemParaMargem & {
  product_id: string;
  preco_unitario_cents: number;
  custo_unitario_cents: number;
} {
  return it.product_id !== null && it.preco_unitario_cents !== null && it.custo_unitario_cents !== null;
}

/**
 * Margem bruta da proposta: (receita − custo) ÷ receita, em centavos inteiros.
 *
 * A receita de cada item é o mesmo subtotal do total (`calcularSubtotal`, com
 * o desconto do item e o piso em zero). Se algum item não tem custo conhecido,
 * a margem fica PARCIAL: receita e custo são somados só sobre os itens com
 * custo, e `itensSemCusto` diz quantos ficaram de fora. Contar o custo que
 * falta como zero mostraria uma margem perto de 100% que ninguém tem.
 */
export function calcularMargem(itens: readonly ItemParaMargem[]): MargemDaProposta {
  let receitaComCustoCents = 0;
  let custoCents = 0;
  let itensComCusto = 0;
  for (const it of itens) {
    if (!custoConhecido(it)) continue;
    itensComCusto += 1;
    receitaComCustoCents += calcularSubtotal(it.quantidade, it.preco_unitario_cents, it.desconto_cents);
    custoCents += Math.round(it.quantidade * it.custo_unitario_cents);
  }
  const margemCents = receitaComCustoCents - custoCents;
  return {
    receitaTotalCents: calcularTotal(itens),
    receitaComCustoCents,
    custoCents,
    margemCents,
    margemPontosBase:
      receitaComCustoCents === 0 ? null : Math.round((margemCents * 10000) / receitaComCustoCents),
    itensComCusto,
    itensSemCusto: itens.length - itensComCusto,
  };
}

/**
 * Pontos-base em percentual com uma casa: 4000 → "40,0%", −2500 → "-25,0%".
 * O separador decimal vem de quem chama (o da moeda da proposta), como no preço.
 */
export function formatarPontosBase(pontosBase: number, separadorDecimal: string): string {
  const decimos = Math.round(Math.abs(pontosBase) / 10);
  const sinal = pontosBase < 0 && decimos > 0 ? "-" : "";
  return `${sinal}${Math.floor(decimos / 10)}${separadorDecimal}${decimos % 10}%`;
}
