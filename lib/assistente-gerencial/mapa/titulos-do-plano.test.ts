import { it, expect } from "vitest";
import { titulosDoPlano } from "./titulos-do-plano";
it("respeita o campo do operador, identifica recorte e mantém as notas fora do pedido", () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({
    id: "privado" + i,
    position: { x: 0, y: 0 },
    data: { label: "A".repeat(130), nota: "privado" },
  }));
  const texto = titulosDoPlano({ nodes }, "Plano", "Recorte");
  expect(texto.length).toBeLessThanOrEqual(1500);
  expect(texto).toContain("Recorte");
  expect(texto).not.toContain("privado");
  expect(titulosDoPlano({ nodes: [] }, "Plano", "Recorte")).toBe("");
});
