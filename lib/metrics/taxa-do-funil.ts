import type { CriadosNaJanela } from "./funil-da-organizacao";

/**
 * A definição única da conversão do funil inteiro, decidida por quem responde pelo produto. As ferramentas
 * de relatório a levam literal, para o modelo não montar a dele. Não é a taxa de fechamento do Painel.
 */
export const DEFINICAO_DA_TAXA_DO_FUNIL = "dos negócios criados no período, quantos estão ganhos hoje";

/** Nula com a leitura cortada (a taxa sairia de uma parte do período) ou sem nenhum criado. */
export function taxaDoFunil(lidos: Pick<CriadosNaJanela, "criados" | "ganhos" | "truncado">): number | null {
  return lidos.truncado || lidos.criados === 0 ? null : lidos.ganhos / lidos.criados;
}
