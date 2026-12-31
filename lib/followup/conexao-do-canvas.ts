/**
 * #6633 — a decisão de uma ligação puxada entre duas bolinhas do canvas,
 * separada do componente para poder ser testada num grafo em memória.
 *
 * O defeito da issue: arrastar de uma saída para uma entrada podia nascer
 * `always` (ou nem nascer) sem que ninguém percebesse. Aqui a aresta só é
 * montada quando a origem e o destino existem e, se veio de uma saída nomeada,
 * essa saída é um ramo real do nó de origem. O `targetHandle` sai sempre com o
 * nome canônico da entrada, o mesmo que o card desenha — é isso que faz a
 * aresta reabrir ligada ao mesmo ponto depois de salvar.
 */
import { conditionForBranch } from "./graph-schema";
import type { FlowEdge } from "./graph-schema";
import { HANDLE_DE_ENTRADA, toFlowNode, type RFEdgeData, type RFNode } from "./graph-mappers";

/** O que o React Flow entrega em `onConnect` (Connection) — estrutural, sem depender da lib. */
export type ConexaoArrastada = {
  source: string | null;
  target: string | null;
  sourceHandle?: string | null;
  targetHandle?: string | null;
};

export type MotivoDaRecusa = "no_inexistente" | "saida_desconhecida";

export type ArestaDaConexao = {
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle: string;
  data: RFEdgeData;
};

export type ResultadoDaConexao =
  | { ok: true; aresta: ArestaDaConexao }
  | { ok: false; motivo: MotivoDaRecusa };

export function montarArestaDaConexao(
  nodes: RFNode[],
  conexao: ConexaoArrastada,
): ResultadoDaConexao {
  const origem = nodes.find((n) => n.id === conexao.source);
  const destino = nodes.find((n) => n.id === conexao.target);
  if (!origem || !destino) return { ok: false, motivo: "no_inexistente" };

  const sourceHandle = conexao.sourceHandle ?? undefined;
  let condition: FlowEdge["condition"] = { type: "always" };
  if (sourceHandle) {
    // A bolinha de onde o usuário arrastou É a saída escolhida. Um id que não
    // corresponde a ramo nenhum não vira `always` em silêncio: antes fazia a
    // aresta reaparecer pendurada no ramo de escape depois de salvar, longe de
    // onde a pessoa soltou.
    const doRamo = conditionForBranch(toFlowNode(origem), sourceHandle);
    if (!doRamo) return { ok: false, motivo: "saida_desconhecida" };
    condition = doRamo;
  }

  return {
    ok: true,
    aresta: {
      source: origem.id,
      target: destino.id,
      ...(sourceHandle ? { sourceHandle } : {}),
      targetHandle: conexao.targetHandle ?? HANDLE_DE_ENTRADA,
      data: { priority: 0, condition },
    },
  };
}
