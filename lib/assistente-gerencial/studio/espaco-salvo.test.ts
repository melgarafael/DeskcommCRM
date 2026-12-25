import { expect, it } from "vitest";
import { nomesEstiloConexao } from "@/lib/visual/estilo-conexao";
import { espacoStudioSchema } from "./espaco-salvo";

const espaco = {
  name: "Planejamento",
  graph: { nodes: [], edges: [] },
  viewport: { x: 0, y: 0, zoom: 1 },
};
it.each(Object.keys(nomesEstiloConexao))(
  "aceita o estilo visual %s do catálogo atual",
  (estilo) => {
    expect(espacoStudioSchema.parse({ ...espaco, connection_style: estilo }).connection_style).toBe(
      estilo,
    );
  },
);
it("recusa estilos desconhecidos e dados de execução no espaço visual", () => {
  expect(espacoStudioSchema.safeParse({ ...espaco, connection_style: "outro" }).success).toBe(
    false,
  );
  expect(
    espacoStudioSchema.safeParse({ ...espaco, connection_style: "suave", executar: true }).success,
  ).toBe(false);
});
