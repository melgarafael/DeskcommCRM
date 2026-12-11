/** Intervalos por fonte para a página da união: rascunhos de IA vêm antes. */
export function intervalosDaPaginaPrioritaria(
  pagina: number,
  tamanho: number,
  prioritarias: number,
) {
  const inicio = (pagina - 1) * tamanho;
  const fim = inicio + tamanho;
  const inicioPrioritario = Math.min(inicio, prioritarias);
  const fimPrioritario = Math.min(fim, prioritarias);
  const inicioRestante = Math.max(0, inicio - prioritarias);
  const fimRestante = Math.max(0, fim - prioritarias);
  return {
    prioritarias:
      fimPrioritario > inicioPrioritario
        ? ([inicioPrioritario, fimPrioritario - 1] as const)
        : null,
    restantes: fimRestante > inicioRestante ? ([inicioRestante, fimRestante - 1] as const) : null,
  };
}
