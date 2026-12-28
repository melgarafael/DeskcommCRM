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
 *
 * `custo_em_outra_moeda` diz que o produto do catálogo está em outra moeda: o
 * custo existe, mas não se soma à receita sem conversão (D11 — nunca converte).
 * Só serve para dizer o MOTIVO; o custo desse item chega como `null`.
 */
export type ItemParaMargem = Pick<
  ProposalItemInput,
  "product_id" | "quantidade" | "preco_unitario_cents" | "desconto_cents"
> & { custo_unitario_cents: number | null; custo_em_outra_moeda?: boolean };

/**
 * Por que um item ficou fora da conta. Um motivo por item, nesta ordem:
 *
 * 1. `outraMoeda` — produto em outra moeda (com ou sem preço);
 * 2. `semCusto` — item à mão, produto sem custo cadastrado ou fora do catálogo;
 * 3. `semPreco` — o custo é conhecido e o que falta é o preço ("a definir").
 *
 * "Sem preço" só aparece quando o preço é a ÚNICA coisa que falta: um item sem
 * preço e sem custo continua fora depois de receber preço, e dizer "sem preço"
 * para ele mandaria a pessoa corrigir o campo errado.
 */
export interface ItensForaDaConta {
  outraMoeda: number;
  semCusto: number;
  semPreco: number;
}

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
  /** Itens fora da conta, por qualquer motivo (a soma de `foraDaConta`). */
  itensSemCusto: number;
  foraDaConta: ItensForaDaConta;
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
  const foraDaConta: ItensForaDaConta = { outraMoeda: 0, semCusto: 0, semPreco: 0 };
  for (const it of itens) {
    if (!custoConhecido(it)) {
      if (it.custo_em_outra_moeda === true) foraDaConta.outraMoeda += 1;
      else if (it.product_id === null || it.custo_unitario_cents === null) foraDaConta.semCusto += 1;
      else foraDaConta.semPreco += 1;
      continue;
    }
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
    foraDaConta,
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
