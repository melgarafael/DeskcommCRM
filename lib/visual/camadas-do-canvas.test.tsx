/**
 * O rótulo de uma ligação continua acima da faixa de clique da vizinha selecionada
 * (#6402, @xyflow 13). A régua é o <ReactFlow> de verdade: cada ligação vive num
 * <svg> próprio com `z-index`, e o e2e `followup-journey` (clique no rótulo da
 * edge-5 com a edge-4 selecionada) mostrou a faixa da selecionada por cima.
 * O rótulo mora no mesmo <svg> da sua ligação, então basta medir o `z-index`
 * dos <svg> (sem `label` aqui: o jsdom não tem `getBBox`, que o rótulo usa).
 */
import { readdirSync, readFileSync } from "node:fs";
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

  // No @xyflow 13 a folga NUMÉRICA do enquadramento é lida em pixels: `padding: 0.2`,
  // que na v12 dava 20% de folga, vira 0 px sem erro de tipo nem de execução
  // (medido: getViewportForBounds 1000x300 em 768x547 → x=0 com 0.2, x=61 com "8%").
  // O follow-up tem régua de comportamento (posicao-inicial-do-no.test.ts); o canvas
  // de automações não tinha nenhuma, e é dele o `ENQUADRAMENTO` local.
  it("nenhum arquivo que usa o @xyflow passa folga numérica (`padding: 0.2`) ao enquadramento", () => {
    const comFolgaNumerica = ["app", "components", "lib"]
      .flatMap((raiz) => readdirSync(raiz, { recursive: true }).map((f) => join(raiz, String(f))))
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => {
        const fonte = readFileSync(f, "utf8");
        return fonte.includes("@xyflow/react") && /\bpadding:\s*\d/.test(fonte);
      });
    expect(comFolgaNumerica).toEqual([]);
  });
});
