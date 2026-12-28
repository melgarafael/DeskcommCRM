import { describe, expect, it } from "vitest";

import { montarArestaDaConexao } from "./conexao-do-canvas";
import { fromReactFlow, HANDLE_DE_ENTRADA, toReactFlow } from "./graph-mappers";
import { flowGraphSchema, type FlowGraph } from "./graph-schema";

/** Fluxo longo (8 passos) com dois ramificadores — o cenário em que o arrasto errava a bolinha. */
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

describe("montarArestaDaConexao (#6633)", () => {
  it("liga um ramo à entrada nomeada sem mover nó e a aresta sobrevive a salvar e reabrir", () => {
    const { nodes, edges } = toReactFlow(GRAFO_LONGO);
    const posicoes = new Map(nodes.map((n) => [n.id, { ...n.position }]));

    const resultado = montarArestaDaConexao(nodes, {
      source: "condition-5",
      target: "action-7",
      sourceHandle: "chk_pago",
      targetHandle: null,
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(HANDLE_DE_ENTRADA).toBe("entrada");
    expect(resultado.aresta.sourceHandle).toBe("chk_pago");
    expect(resultado.aresta.targetHandle).toBe("entrada");
    expect(resultado.aresta.data.condition).toEqual({ type: "branch", branch_id: "chk_pago" });

    const nova = { id: "edge-11", ...resultado.aresta };
    const salvo = fromReactFlow(nodes, [...edges, nova]);
    expect(flowGraphSchema.safeParse(salvo).success).toBe(true);

    const reaberto = toReactFlow(salvo);
    const reaberta = reaberto.edges.find((e) => e.id === "edge-11");
    expect(reaberta?.sourceHandle).toBe("chk_pago");
    expect(reaberta?.targetHandle).toBe("entrada");
    expect(new Map(reaberto.nodes.map((n) => [n.id, { ...n.position }]))).toEqual(posicoes);
    expect(new Map(nodes.map((n) => [n.id, { ...n.position }]))).toEqual(posicoes);
  });

  it("recusa saída que não é ramo do nó de origem", () => {
    const { nodes } = toReactFlow(GRAFO_LONGO);
    const resultado = montarArestaDaConexao(nodes, {
      source: "condition-5",
      target: "action-7",
      sourceHandle: "ramo_apagado",
      targetHandle: HANDLE_DE_ENTRADA,
    });
    expect(resultado).toEqual({ ok: false, motivo: "saida_desconhecida" });
  });
});
