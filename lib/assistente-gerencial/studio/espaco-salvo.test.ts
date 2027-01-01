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

it("salva filtros de oportunidades e recusa o vínculo ou a cópia dos resultados de um contato", () => {
  const filtros = { tipo: "oportunidades", status: "open", periodo: 30 };
  const salvar = (bloco: object) =>
    espacoStudioSchema.safeParse({
      ...espaco,
      connection_style: "suave",
      graph: {
        nodes: [{ id: "a", position: { x: 0, y: 0 }, data: { label: "Vendas", bloco } }],
        edges: [],
      },
    });
  expect(salvar(filtros).success).toBe(true);
  const contact_id = "11770000-0000-4000-8000-000000000001";
  expect(salvar({ ...filtros, contact_id }).success).toBe(false);
  expect(salvar({ ...filtros, resultados: [{ contact_id, nome: "Fictício" }] }).success).toBe(false);
});
