import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConexaoArrastada } from "@/lib/followup/conexao-do-canvas";
import { fromReactFlow, HANDLE_DE_ENTRADA, toReactFlow, type RFEdge, type RFNode } from "@/lib/followup/graph-mappers";
import { flowGraphSchema, type FlowGraph } from "@/lib/followup/graph-schema";
import type { FollowupFlowDetailRow } from "@/hooks/followup/useFollowupFlow";
import { FlowCanvas } from "./FlowCanvas";
import { NodeCard } from "./nodes/NodeCard";
import { NODE_VISUALS } from "./nodes/nodeVisuals";

type PropsDoCanvas = {
  nodes: RFNode[];
  edges: RFEdge[];
  onConnect: (conexao: ConexaoArrastada) => void;
};

const captura = vi.hoisted(() => ({ props: null as PropsDoCanvas | null }));

vi.mock("@xyflow/react", () => ({
  Background: () => null,
  Controls: () => null,
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  ReactFlow: (props: PropsDoCanvas) => {
    captura.props = props;
    return null;
  },
  Handle: ({ id, type }: { id?: string; type?: string }) => (
    <span data-testid={`handle-${type ?? "sem-tipo"}`} data-handle-id={id ?? ""} />
  ),
  Position: { Top: "top", Right: "right", Bottom: "bottom", Left: "left" },
  ConnectionLineType: { SmoothStep: "smoothstep" },
  addEdge: (aresta: RFEdge, arestas: RFEdge[]) => {
    const repetida = arestas.some(
      (e) =>
        e.source === aresta.source &&
        e.target === aresta.target &&
        e.sourceHandle === aresta.sourceHandle &&
        e.targetHandle === aresta.targetHandle,
    );
    return repetida ? arestas : [...arestas, aresta];
  },
  useNodesState: (inicial: RFNode[]) => {
    const [nodes, setNodes] = useState(inicial);
    return [nodes, setNodes, () => {}];
  },
  useEdgesState: (inicial: RFEdge[]) => {
    const [edges, setEdges] = useState(inicial);
    return [edges, setEdges, () => {}];
  },
  useReactFlow: () => ({ screenToFlowPosition: (p: unknown) => p, fitView: async () => {} }),
}));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/followup/useFollowupFlow", () => ({ useFollowupFlow: () => ({ data: undefined }) }));
vi.mock("@/components/visual/useAreaDoDesenho", () => ({
  useAreaDoDesenho: () => ({ editor: { current: null }, area: { current: null } }),
}));
vi.mock("@/components/visual/useEstiloConexao", () => ({
  useEstiloConexao: () => ["angular", () => {}],
}));
vi.mock("@/components/assistente-gerencial/ChatDoEditor", () => ({ ChatDoEditor: () => null }));
vi.mock("@/components/visual/LinhaConexaoCanvas", () => ({ LinhaConexaoCanvas: () => null }));
vi.mock("./PublishBar", () => ({ PublishBar: () => null }));
vi.mock("./NodePalette", () => ({ NodePalette: () => null }));
vi.mock("./NodeConfigPanel", () => ({ NodeConfigPanel: () => null }));
vi.mock("./EdgeConfigPanel", () => ({ EdgeConfigPanel: () => null }));
vi.mock("./EtapasDoFluxo", () => ({
  EtapasDoFluxoProvider: ({ children }: { children: ReactNode }) => children,
  useEtapasDoFluxo: () => ({ nomes: {} }),
}));

const GRAFO_LONGO: FlowGraph = {
  nodes: [
    { id: "trigger-1", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
    {
      id: "condition-2",
      type: "condition",
      label: "Triagem",
      position: { x: 0, y: 100 },
      config: {
        combinator: "and",
        branching: "per_check",
        checks: [
          { id: "chk_vip", label: "VIP", field: "tag", op: "contains", value: "vip" },
          { id: "chk_frio", label: "Frio", field: "tag", op: "contains", value: "frio" },
        ],
      },
    },
    { id: "wait-3", type: "wait", label: "Espera 1", position: { x: 0, y: 200 }, config: { mode: "fixed", duration_ms: 300_000 } },
    { id: "action-4", type: "action", label: "Oi", position: { x: 0, y: 300 }, config: { mode: "text", body: "Oi" } },
    {
      id: "condition-5",
      type: "condition",
      label: "Pagou?",
      position: { x: 0, y: 400 },
      config: {
        combinator: "and",
        branching: "per_check",
        checks: [{ id: "chk_pago", label: "Pago", field: "tag", op: "contains", value: "pago" }],
      },
    },
    { id: "wait-6", type: "wait", label: "Espera 2", position: { x: 0, y: 500 }, config: { mode: "fixed", duration_ms: 300_000 } },
    { id: "action-7", type: "action", label: "Obrigado", position: { x: 0, y: 600 }, config: { mode: "text", body: "Obrigado" } },
    { id: "end-8", type: "end", label: "Fim", position: { x: 0, y: 700 }, config: { outcome: "exhausted" } },
  ],
  edges: [
    { id: "edge-1", source: "trigger-1", target: "condition-2", priority: 0, condition: { type: "always" } },
    { id: "edge-2", source: "condition-2", target: "wait-3", priority: 0, condition: { type: "branch", branch_id: "chk_vip" } },
    { id: "edge-3", source: "condition-2", target: "action-4", priority: 0, condition: { type: "branch", branch_id: "chk_frio" } },
    { id: "edge-4", source: "condition-2", target: "wait-6", priority: 0, condition: { type: "always" } },
    { id: "edge-5", source: "wait-3", target: "action-7", priority: 0, condition: { type: "always" } },
    { id: "edge-6", source: "action-4", target: "condition-5", priority: 0, condition: { type: "always" } },
    { id: "edge-7", source: "condition-5", target: "wait-6", priority: 0, condition: { type: "branch", branch_id: "chk_pago" } },
    { id: "edge-8", source: "condition-5", target: "end-8", priority: 0, condition: { type: "always" } },
    { id: "edge-9", source: "wait-6", target: "end-8", priority: 0, condition: { type: "always" } },
    { id: "edge-10", source: "action-7", target: "end-8", priority: 0, condition: { type: "always" } },
  ],
};

const DETALHE = {
  id: "flow-1",
  name: "Retomada 6633",
  status: "draft",
  draft_graph: GRAFO_LONGO,
  handoff_policy: "pause",
  send_when_assigned: false,
  trigger_config: {},
  surface: "followup",
  updated_at: "2026-12-20T00:00:00.000Z",
  versions_count: 1,
  previous_version_id: null,
} as unknown as FollowupFlowDetailRow;

describe("FlowCanvas — arrastar entre conectores (#6633)", () => {
  beforeEach(() => {
    captura.props = null;
  });

  function montarCanvas() {
    render(<FlowCanvas flowId="flow-1" initialData={DETALHE} />);
    if (!captura.props) throw new Error("o canvas não montou");
    return captura.props;
  }

  it("liga dois nós num fluxo longo sem mover o nó; a aresta nasce com os handles e sobrevive a salvar e reabrir", () => {
    const props = montarCanvas();
    const posicoesAntes = new Map(props.nodes.map((n) => [n.id, { ...n.position }]));
    const arestasAntes = props.edges.length;

    act(() => {
      props.onConnect({
        source: "condition-5",
        target: "action-7",
        sourceHandle: "chk_pago",
        targetHandle: HANDLE_DE_ENTRADA,
      });
    });

    const depois = captura.props!;
    expect(depois.edges).toHaveLength(arestasAntes + 1);
    expect(new Map(depois.nodes.map((n) => [n.id, { ...n.position }]))).toEqual(posicoesAntes);

    const nascida = depois.edges.find((e) => e.source === "condition-5" && e.target === "action-7");
    expect(nascida).toBeDefined();
    expect(HANDLE_DE_ENTRADA).toBe("entrada");
    expect(nascida?.sourceHandle).toBe("chk_pago");
    expect(nascida?.targetHandle).toBe("entrada");

    const salvo = fromReactFlow(depois.nodes, depois.edges);
    expect(flowGraphSchema.safeParse(salvo).success).toBe(true);
    const reaberto = toReactFlow(salvo);
    const reaberta = reaberto.edges.find((e) => e.id === nascida?.id);
    expect(reaberta?.sourceHandle).toBe("chk_pago");
    expect(reaberta?.targetHandle).toBe("entrada");
    expect(new Map(reaberto.nodes.map((n) => [n.id, { ...n.position }]))).toEqual(posicoesAntes);
  });

  it("recusa arrastar de uma saída que não é ramo do nó de origem", () => {
    const props = montarCanvas();
    const antes = props.edges.length;

    act(() => {
      props.onConnect({
        source: "condition-5",
        target: "action-7",
        sourceHandle: "ramo_que_nao_existe",
        targetHandle: HANDLE_DE_ENTRADA,
      });
    });

    expect(captura.props!.edges).toHaveLength(antes);
  });

  it("o card tem a bolinha de entrada nomeada com o handle canônico", () => {
    render(<NodeCard id="action-1" visual={NODE_VISUALS.action} label="Passo" subtitle="Oi" />);
    expect(screen.getByTestId("handle-target").getAttribute("data-handle-id")).toBe("entrada");
  });

  it("a bolinha de ligação tem área de toque maior que o desenho, para o arrasto não virar arrasto de nó", () => {
    const css = readFileSync(join(__dirname, "../../../../../globals.css"), "utf8");
    const regra = css.match(
      /\.react-flow\.canvas-conexoes-compartilhadas \.react-flow__handle::before\s*\{([^}]*)\}/,
    );
    expect(regra).not.toBeNull();
    expect(regra?.[1]).toMatch(/content:\s*""/);
    expect(regra?.[1]).toMatch(/inset:\s*-0\.5rem/);
  });
});
