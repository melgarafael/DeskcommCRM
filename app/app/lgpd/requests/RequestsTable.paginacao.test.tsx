import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.releasePointerCapture = vi.fn();

const mocks = vi.hoisted(() => ({
  pedidos: [] as Array<Record<string, unknown>>,
  meta: { total: 57, page: 1, limit: 20, has_more: true },
}));

vi.mock("@/hooks/useLgpdRequests", () => ({
  useLgpdRequests: (filtros: Record<string, unknown>) => {
    mocks.pedidos.push(filtros);
    return {
      isLoading: false,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
      data: { data: [], meta: { ...mocks.meta, page: filtros.page } },
    };
  },
}));

import { RequestsTable } from "./RequestsTable";

beforeEach(() => {
  mocks.pedidos = [];
  mocks.meta = { total: 57, page: 1, limit: 20, has_more: true };
});
afterEach(cleanup);

const ultimo = () => mocks.pedidos[mocks.pedidos.length - 1];

it("mostra o total da organização e pede a página clicada com o tamanho escolhido", () => {
  render(<RequestsTable />);
  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 1–20 de 57");
  expect(ultimo()).toMatchObject({ page: 1, limit: 20 });

  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(ultimo()).toMatchObject({ page: 2, limit: 20 });
  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 21–40 de 57");
});

it("com o filtro de SLA ligado volta à página 1 e não anuncia total, porque a rota filtra o balde depois do corte", async () => {
  const user = userEvent.setup();
  render(<RequestsTable />);
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(ultimo()).toMatchObject({ page: 2 });

  const combos = screen.getAllByRole("combobox");
  await user.click(combos[2]!);
  await user.click(await screen.findByRole("option", { name: "Vencido" }));

  expect(ultimo()).toMatchObject({ page: 1, sla_bucket: "overdue" });
  expect(screen.queryByTestId("paginacao-resumo")).not.toBeInTheDocument();
  expect(screen.getByText("página 1")).toBeInTheDocument();
});
