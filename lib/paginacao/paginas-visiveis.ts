/**
 * Os números que cabem no rodapé: sempre a primeira e a última, a atual e as
 * vizinhas; o resto vira reticências. Com 7 páginas ou menos, todas.
 */
export function paginasVisiveis(atual: number, total: number): Array<number | "…"> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const meio = [atual - 1, atual, atual + 1].filter((n) => n > 1 && n < total);
  const saida: Array<number | "…"> = [1];
  if (meio[0]! > 2) saida.push("…");
  saida.push(...meio);
  if (meio[meio.length - 1]! < total - 1) saida.push("…");
  saida.push(total);
  return saida;
}
