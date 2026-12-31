import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("./_parcelas", () => ({ Parcelas: () => null }));

import { Honorarios } from "./_client";

afterEach(cleanup);

function contrato(n: number) {
  return {
    id: `contrato-${n}`,
    lead_id: null,
    modelo: "fixo",
    valor_fixo_cents: 1000 * n,
    percentual_exito: null,
    repasse_advogado_pct: null,
    created_at: "2026-12-01T00:00:00Z",
  };
}

it("lista os contratos por página, com o total da organização no rodapé", async () => {
  api.get.mockImplementation(async (url: string) => {
    const pagina = Number(new URL(url, "http://x").searchParams.get("page"));
    return { data: [contrato(pagina)], meta: { total: 45, total_pages: 3 } };
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Honorarios podeGerenciar={false} />
    </QueryClientProvider>,
  );

  expect(await screen.findByTestId("contrato-contrato-1")).toBeInTheDocument();
  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 1–20 de 45");
  expect(api.get).toHaveBeenLastCalledWith("/api/v1/honorarios/contratos?page=1&per_page=20");

  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(await screen.findByTestId("contrato-contrato-2")).toBeInTheDocument();
  expect(api.get).toHaveBeenLastCalledWith("/api/v1/honorarios/contratos?page=2&per_page=20");
});
