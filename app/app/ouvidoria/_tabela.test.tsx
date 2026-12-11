import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TabelaDeManifestacoes } from "./_tabela";

afterEach(cleanup);
it("mostra páginas numeradas mantendo o filtro de status nos links", () => {
  render(
    <TabelaDeManifestacoes
      manifestacoes={[
        {
          id: "a",
          protocolo: "P-1",
          canal: "web",
          status: "recebida",
          createdAt: "2026-12-01T00:00:00Z",
        },
      ]}
      pagina={2}
      total={60}
      temMais
      statusFiltro="recebida"
      idioma="pt-BR"
    />,
  );
  expect(screen.getByText("Mostrando 26–26 de 60")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Página 3" })).toHaveAttribute(
    "href",
    "/app/ouvidoria?status=recebida&pagina=3",
  );
  expect(screen.getByRole("link", { name: "Página 2" })).toHaveAttribute("aria-current", "page");
});
