import type { Stage } from "@/lib/kanban/types";

export interface ResultadoNaEtapa {
  stage: Stage;
  quantidade: number;
}

export interface ResumoDaBuscaNoQuadro {
  total: number;
  etapas: ResultadoNaEtapa[];
}

export function resumirResultadosPorEtapa(
  etapas: readonly Stage[],
  agrupados: ReadonlyMap<string, readonly unknown[]>,
): ResumoDaBuscaNoQuadro {
  const comResultado: ResultadoNaEtapa[] = [];
  let total = 0;
  for (const stage of etapas) {
    const quantidade = agrupados.get(stage.id)?.length ?? 0;
    if (quantidade === 0) continue;
    total += quantidade;
    comResultado.push({ stage, quantidade });
  }
  return { total, etapas: comResultado };
}
