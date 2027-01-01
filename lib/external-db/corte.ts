/**
 * Os dois tetos da resposta de uma receita: itens (`limiteMax`) e bytes da
 * conexão. A primeira linha sempre entra: nunca devolver vazio por ela ser larga.
 */
export function cortarPelosTetos(
  todas: Record<string, unknown>[],
  limiteMax: number,
  maxResponseBytes: number,
): { linhas: Record<string, unknown>[]; limite: number; truncado: boolean } {
  const limite = Math.max(1, Math.floor(limiteMax) || 1);
  const linhas: Record<string, unknown>[] = [];
  let bytes = 0;
  for (const linha of todas.slice(0, limite)) {
    const tamanho = JSON.stringify(linha).length;
    if (linhas.length > 0 && bytes + tamanho > maxResponseBytes) break;
    linhas.push(linha);
    bytes += tamanho;
  }
  return { linhas, limite, truncado: linhas.length < todas.length };
}
