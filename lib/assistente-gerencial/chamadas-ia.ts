/** O SDK pode deixar as chamadas de ferramenta no primeiro passo e terminar em texto.
 * Se houver passos, não somar `toolCalls` do topo: ele pode repetir a última chamada. */
export type ChamadaDeFerramenta = { toolName: string; input: unknown };

export function chamadasDaFerramenta(
  resultado: {
    steps?: ReadonlyArray<{ toolCalls?: ReadonlyArray<ChamadaDeFerramenta> }>;
    toolCalls?: ReadonlyArray<ChamadaDeFerramenta>;
  },
  nome: string,
): ChamadaDeFerramenta[] {
  const passos = resultado.steps?.flatMap((passo) => passo.toolCalls ?? []) ?? [];
  const chamadas = passos.length ? passos : (resultado.toolCalls ?? []);
  return chamadas.filter((chamada) => chamada.toolName === nome);
}
