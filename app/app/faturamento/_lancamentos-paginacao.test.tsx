import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ListaDeLancamentos } from "./_lancamentos";

afterEach(cleanup);
it("oferece paginação e ordenação sem alterar as ações da linha", () => {
  const pagina = vi.fn();
  const ordenar = vi.fn();
  render(<ListaDeLancamentos lancamentos={[{ id: "a", direction: "out", amount_cents: 123, currency: "BRL", description: "Aluguel", entry_date: "2026-12-01", status: "pending", origin: "manual" }]} contas={[]} moeda="BRL" podeLancar onCriar={vi.fn()} onPagar={vi.fn()} onRemover={vi.fn()} pagina={1} tamanho={20} total={45} ordem="desc" onPagina={pagina} onTamanho={vi.fn()} onOrdenar={ordenar} />);
  expect(screen.getByText("Aluguel")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(pagina).toHaveBeenCalledWith(2);
  fireEvent.click(screen.getByRole("button", { name: /Data ↓/ }));
  expect(ordenar).toHaveBeenCalledOnce();
});

it("permite voltar de uma página que não pôde ser carregada", () => {
  const mudarPagina = vi.fn();
  render(<ListaDeLancamentos lancamentos={[]} contas={[]} moeda="BRL" podeLancar={false} onCriar={vi.fn()} onPagar={vi.fn()} onRemover={vi.fn()} pagina={3} tamanho={20} total={0} erro onPagina={mudarPagina} tentarNovamente={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(mudarPagina).toHaveBeenCalledWith(2);
});
