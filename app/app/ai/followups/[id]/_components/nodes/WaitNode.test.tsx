/**
 * #5346 — a espera por data tem duas saídas («Sem data» e «Sempre»), e
 * `toReactFlow` liga cada aresta ao handle do SEU ramo. Se o card não desenha
 * esses handles, o React Flow não acha a bolinha e a aresta some do canvas ao
 * reabrir um fluxo publicado (medido pela tela: 3 arestas no banco, 1 na tela).
 *
 * A propriedade medida aqui é a que o React Flow exige: todo `sourceHandle`
 * que o mapeador dá a uma aresta que sai deste nó existe como handle de saída
 * desenhado pelo card. O desenho em pixels é da prova de tela.
 */
import { render } from "@testing-library/react";
import type { NodeProps } from "@xyflow/react";
import { describe, expect, it, vi } from "vitest";

import { toReactFlow, type RFNode } from "@/lib/followup/graph-mappers";
import type { FlowGraph, FlowNode } from "@/lib/followup/graph-schema";
import { WaitNode } from "./WaitNode";

vi.mock("../EtapasDoFluxo", () => ({
  useEtapasDoFluxo: () => ({ etapas: [], carregando: false, falhou: false, nomes: {} }),
}));
vi.mock("@xyflow/react", () => ({
  Handle: ({ type, id }: { type: string; id?: string }) => (
    <i data-testid="handle" data-tipo={type} data-handle-id={id ?? ""} />
  ),
  Position: { Top: "top", Right: "right", Bottom: "bottom", Left: "left" },
}));

const fim = (id: string): FlowNode => ({
  id,
  type: "end",
  label: id,
  position: { x: 0, y: 0 },
  config: { outcome: "exhausted" },
});

function grafoComEspera(config: Extract<FlowNode, { type: "wait" }>["config"]): FlowGraph {
  return {
    nodes: [
      { id: "wait-2", type: "wait", label: "Espera", position: { x: 0, y: 0 }, config },
      fim("end-3"),
      fim("end-4"),
    ],
    edges: [
      { id: "edge-2", source: "wait-2", target: "end-3", priority: 0, condition: { type: "always" } },
      ...(config.mode === "until_lead_date"
        ? [
            {
              id: "edge-3",
              source: "wait-2",
              target: "end-4",
              priority: 0,
              condition: { type: "branch" as const, branch_id: "sem_data" },
            },
          ]
        : []),
    ],
  };
}

function reabrir(grafo: FlowGraph) {
  const { nodes, edges } = toReactFlow(grafo);
  const no = nodes.find((n) => n.id === "wait-2")!;
  const props: NodeProps<RFNode> = {
    id: no.id,
    type: "wait",
    data: no.data,
    selected: false,
    dragging: false,
    zIndex: 0,
    selectable: true,
    deletable: true,
    draggable: true,
    isConnectable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  };
  const { container } = render(<WaitNode {...props} />);
  const saidas = Array.from(container.querySelectorAll('[data-tipo="source"]')).map(
    (h) => h.getAttribute("data-handle-id") ?? "",
  );
  const pedidas = edges.filter((e) => e.source === "wait-2").map((e) => e.sourceHandle ?? "");
  return { saidas, pedidas };
}

describe("WaitNode — toda aresta reaberta acha a sua bolinha", () => {
  it("espera por data: as duas arestas (Sempre e Sem data) têm handle desenhado", () => {
    const { saidas, pedidas } = reabrir(grafoComEspera({ mode: "until_lead_date", key: "retomar_em" }));

    expect(pedidas).toHaveLength(2);
    expect(saidas).toHaveLength(2);
    for (const handle of pedidas) expect(saidas).toContain(handle);
  });

  it("espera fixa: segue com a bolinha única, e a aresta não pede handle nomeado", () => {
    const { saidas, pedidas } = reabrir(grafoComEspera({ mode: "fixed", duration_ms: 3_600_000 }));

    expect(saidas).toEqual([""]);
    expect(pedidas).toEqual([""]);
  });
});
