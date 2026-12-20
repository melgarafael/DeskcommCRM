import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AvisosDeConexao } from "./AvisosDeConexao";
import type { FlowGraph } from "@/lib/followup/graph-schema";

const GRAFO: FlowGraph = {
  nodes: [
    { id: "trigger-1", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
    { id: "action-2", type: "action", label: "Primeiro toque", position: { x: 0, y: 100 }, config: { mode: "text", body: "Oi" } },
    { id: "wait-3", type: "wait", label: "Espera esquecida", position: { x: 0, y: 200 }, config: { mode: "fixed", duration_ms: 300_000 } },
    { id: "end-4", type: "end", label: "Fim", position: { x: 0, y: 300 }, config: { outcome: "exhausted" } },
  ],
  edges: [
    { id: "edge-1", source: "trigger-1", target: "action-2", priority: 0, condition: { type: "always" } },
    { id: "edge-2", source: "action-2", target: "end-4", priority: 0, condition: { type: "always" } },
  ],
};

describe("AvisosDeConexao (#6633)", () => {
  it("mostra na barra o nó sem ligação pelo nome que a pessoa vê", () => {
    render(<AvisosDeConexao graph={GRAFO} />);
    const aviso = screen.getByTestId("avisos-de-conexao");
    expect(aviso).toHaveTextContent("Nós sem ligação:");
    expect(aviso).toHaveTextContent("Espera esquecida");
  });

  it("some quando o fluxo está todo ligado", () => {
    render(
      <AvisosDeConexao
        graph={{
          nodes: GRAFO.nodes.filter((n) => n.id !== "wait-3"),
          edges: GRAFO.edges,
        }}
      />,
    );
    expect(screen.queryByTestId("avisos-de-conexao")).toBeNull();
  });
});
