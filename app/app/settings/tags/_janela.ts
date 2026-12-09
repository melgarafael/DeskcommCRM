/** Calcula o intervalo na ordenação ascendente do banco para exibir qualquer direção. */
export function janelaDeTags(
  total: number,
  paginaPedida: number,
  tamanho: number,
  ordem: "asc" | "desc",
) {
  const pagina = Math.min(paginaPedida, Math.max(1, Math.ceil(total / tamanho)));
  const inicio = (pagina - 1) * tamanho;
  const quantidade = Math.max(0, Math.min(tamanho, total - inicio));
  return {
    pagina,
    quantidade,
    offset: ordem === "desc" ? Math.max(0, total - inicio - quantidade) : inicio,
  };
}
