// lib/propostas/total.ts
import type { ProposalItemInput } from "./tipos";

export function calcularSubtotal(quantidade: number, precoUnitarioCents: number, descontoCents: number): number {
  return Math.max(0, Math.round(quantidade * precoUnitarioCents) - descontoCents);
}

/**
 * Total em centavos. Item sem preço (§5.2, "a definir") não entra na soma —
 * nem ele, nem o desconto dele. Cada item com preço trava em ZERO se o
 * desconto exceder o subtotal — nunca deixa um item negativo puxar o total
 * pra baixo do que os outros itens somam sozinhos.
 */
export function calcularTotal(
  itens: readonly Pick<ProposalItemInput, "quantidade" | "preco_unitario_cents" | "desconto_cents">[],
): number {
  return itens.reduce((acc, it) => {
    if (it.preco_unitario_cents === null) return acc;
    return acc + calcularSubtotal(it.quantidade, it.preco_unitario_cents, it.desconto_cents);
  }, 0);
}
