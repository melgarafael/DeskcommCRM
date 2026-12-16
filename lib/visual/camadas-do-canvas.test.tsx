/**
 * O rótulo de uma ligação continua acima da faixa de clique da vizinha selecionada
 * (#6402, @xyflow 13). A régua é o <ReactFlow> de verdade: cada ligação vive num
 * <svg> próprio com `z-index`, e o e2e `followup-journey` (clique no rótulo da
 * edge-5 com a edge-4 selecionada) mostrou a faixa da selecionada por cima.
 * O rótulo mora no mesmo <svg> da sua ligação, então basta medir o `z-index`
 * dos <svg> (sem `label` aqui: o jsdom não tem `getBBox`, que o rótulo usa).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { ReactFlow, ReactFlowProvider, Position, type Edge, type Node } from "@xyflow/react";
import { CAMADAS_DO_CANVAS } from "./camadas-do-canvas";

const handles = (tipo: "source" | "target", y: number) => [
  { id: null, type: tipo, position: tipo === "source" ? Position.Bottom : Position.Top, x: 50, y, width: 1, height: 1 },
];
const no = (id: string, x: number, y: number): Node => ({
  id,
  position: { x, y },
  data: { label: id },
  width: 100,
  height: 40,
  handles: [...handles("source", 40), ...handles("target", 0)],
});

function zIndexDasLigacoes(container: HTMLElement): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of container.querySelectorAll<SVGGElement>("g.react-flow__edge")) {
    const id = g.getAttribute("data-id") ?? g.getAttribute("data-testid") ?? "";
    out[id.replace(/^rf__edge-/, "")] = (g.closest("svg") as SVGSVGElement).style.zIndex;
  }
  return out;
}

describe("camadas das ligações no canvas", () => {
  it("a ligação selecionada não sobe acima do rótulo da vizinha", () => {
    const nodes = [no("classifica", 100, 0), no("fim-a", 0, 200), no("fim-b", 200, 200)];
    const edges: Edge[] = [
      { id: "edge-4", source: "classifica", target: "fim-a", selected: true },
      { id: "edge-5", source: "classifica", target: "fim-b" },
    ];
    const { container } = render(
      <ReactFlowProvider>
        <div style={{ width: 800, height: 600 }}>
          <ReactFlow nodes={nodes} edges={edges} width={800} height={600} {...CAMADAS_DO_CANVAS} />
        </div>
      </ReactFlowProvider>,
    );
    const z = zIndexDasLigacoes(container);
    expect(Object.keys(z).sort()).toEqual(["edge-4", "edge-5"]);
    expect(z["edge-4"]).toBe(z["edge-5"]);
  });

  it.each([
    "app/app/ai/followups/[id]/_components/FlowCanvas.tsx",
    "app/app/webhooks/automacoes/[id]/_components/CanvasDaAutomacao.tsx",
  ])("%s passa as camadas ao <ReactFlow>", (arquivo) => {
    const fonte = readFileSync(join(process.cwd(), arquivo), "utf8");
    expect(fonte).toMatch(/<ReactFlow\b[^>]*\{\.\.\.CAMADAS_DO_CANVAS\}/);
  });
});
