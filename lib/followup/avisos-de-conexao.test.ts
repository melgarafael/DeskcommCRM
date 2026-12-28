import { describe, expect, it } from "vitest";

import { avisosDeConexao } from "./avisos-de-conexao";
import type { FlowGraph } from "./graph-schema";

function grafoComSoltaEOrfa(): FlowGraph {
  return {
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
          checks: [{ id: "chk_vip", label: "VIP", field: "tag", op: "contains", value: "vip" }],
        },
      },
      { id: "action-3", type: "action", label: "Oi", position: { x: 0, y: 200 }, config: { mode: "text", body: "Oi" } },
      { id: "wait-4", type: "wait", label: "Espera solta", position: { x: 0, y: 300 }, config: { mode: "fixed", duration_ms: 300_000 } },
      { id: "end-5", type: "end", label: "Fim", position: { x: 0, y: 400 }, config: { outcome: "exhausted" } },
    ],
    edges: [
      { id: "edge-1", source: "trigger-1", target: "condition-2", priority: 0, condition: { type: "always" } },
      { id: "edge-2", source: "condition-2", target: "action-3", priority: 0, condition: { type: "branch", branch_id: "chk_vip" } },
      { id: "edge-3", source: "condition-2", target: "end-5", priority: 0, condition: { type: "always" } },
      // A condição aponta para um ramo que este nó não tem mais: a aresta
      // salva não encontra bolinha ao reabrir.
      { id: "edge-4", source: "condition-2", target: "action-3", priority: 0, condition: { type: "branch", branch_id: "ramo_apagado" } },
    ],
  };
}

describe("avisosDeConexao (#6633)", () => {
  it("avisa o nó sem ligação e a aresta cuja condição não pousa em ramo nenhum", () => {
    const avisos = avisosDeConexao(grafoComSoltaEOrfa());
    expect(avisos).toContainEqual({ code: "no_desconectado", node_id: "wait-4" });
    expect(avisos).toContainEqual({
      code: "aresta_invalida",
      edge_id: "edge-4",
      node_id: "condition-2",
      motivo: "condicao_sem_ramo",
    });
  });

  it("não avisa nada num fluxo todo ligado e com ramos existentes", () => {
    const grafo = grafoComSoltaEOrfa();
    grafo.edges = grafo.edges.filter((e) => e.id !== "edge-4");
    grafo.edges.push({
      id: "edge-5",
      source: "action-3",
      target: "wait-4",
      priority: 0,
      condition: { type: "always" },
    });
    grafo.edges.push({
      id: "edge-6",
      source: "wait-4",
      target: "end-5",
      priority: 0,
      condition: { type: "always" },
    });
    expect(avisosDeConexao(grafo)).toEqual([]);
  });

  it("avisa aresta com origem ou destino que não existe mais", () => {
    const grafo = grafoComSoltaEOrfa();
    grafo.edges.push({
      id: "edge-fantasma",
      source: "action-3",
      target: "no-apagado",
      priority: 0,
      condition: { type: "always" },
    });
    expect(avisosDeConexao(grafo)).toContainEqual({
      code: "aresta_invalida",
      edge_id: "edge-fantasma",
      node_id: "action-3",
      motivo: "origem_ou_destino_ausente",
    });
  });
});
