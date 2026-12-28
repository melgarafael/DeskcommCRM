/**
 * #6633 — avisos de ligação do RASCUNHO do fluxo (puro, sem banco).
 *
 * Publicar já reprova fluxo sem caminho até um fim; o rascunho, porém, ficava
 * calado quando sobrava nó solto ou quando uma aresta apontava para um ramo que
 * o nó não tem mais (a condição guardada ficou órfã e a aresta some do desenho
 * ao reabrir). O canvas usa estes avisos para mostrar o problema enquanto a
 * pessoa edita, antes de tentar publicar.
 */
import { branchIdForCondition } from "./graph-schema";
import type { FlowGraph } from "./graph-schema";

export type MotivoDaArestaInvalida = "origem_ou_destino_ausente" | "condicao_sem_ramo";

export type AvisoDeConexao =
  | { code: "no_desconectado"; node_id: string }
  | {
      code: "aresta_invalida";
      edge_id: string;
      node_id: string | null;
      motivo: MotivoDaArestaInvalida;
    };

export function avisosDeConexao(graph: FlowGraph): AvisoDeConexao[] {
  const nosPorId = new Map(graph.nodes.map((n) => [n.id, n]));
  const ligados = new Set<string>();
  const invalidos: AvisoDeConexao[] = [];

  for (const aresta of graph.edges) {
    const origem = nosPorId.get(aresta.source);
    const destinoExiste = nosPorId.has(aresta.target);
    if (!origem || !destinoExiste) {
      invalidos.push({
        code: "aresta_invalida",
        edge_id: aresta.id,
        node_id: origem?.id ?? null,
        motivo: "origem_ou_destino_ausente",
      });
      continue;
    }
    if (branchIdForCondition(origem, aresta.condition) === null) {
      invalidos.push({
        code: "aresta_invalida",
        edge_id: aresta.id,
        node_id: origem.id,
        motivo: "condicao_sem_ramo",
      });
      continue;
    }
    ligados.add(aresta.source);
    ligados.add(aresta.target);
  }

  const soltos: AvisoDeConexao[] = graph.nodes
    .filter((n) => !ligados.has(n.id))
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => ({ code: "no_desconectado" as const, node_id: n.id }));

  return [...soltos, ...invalidos];
}
