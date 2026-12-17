import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.releasePointerCapture = vi.fn();

const mocks = vi.hoisted(() => ({
  pedidos: [] as Array<Record<string, unknown>>,
  linhas: [] as Array<Record<string, unknown>>,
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
      data: { data: mocks.linhas, meta: { ...mocks.meta, page: filtros.page } },
    };
  },
}));

import { RequestsTable } from "./RequestsTable";

const pedidoOk = (n: number) => ({
  id: `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`,
  organization_id: "o",
  request_type: "data_request",
  source: "manual",
  contact_id: null,
  external_customer_id: null,
  status: "received",
  attempts: 0,
  received_at: new Date().toISOString(),
  due_at: null,
  completed_at: null,
  emergency: false,
  scope: "contact",
  error_message: null,
  sla_bucket: "ok",
});

beforeEach(() => {
  mocks.pedidos = [];
  mocks.linhas = [];
  mocks.meta = { total: 57, page: 1, limit: 20, has_more: true };
});
afterEach(cleanup);

const ultimo = () => mocks.pedidos[mocks.pedidos.length - 1];

const escolherSla = async (nome: string) => {
  const user = userEvent.setup();
  const combos = screen.getAllByRole("combobox");
  await user.click(combos[2]!);
  await user.click(await screen.findByRole("option", { name: nome }));
};

it("mostra o total da organização e pede a página clicada com o tamanho escolhido", () => {
  render(<RequestsTable />);
  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 1–20 de 57");
  expect(ultimo()).toMatchObject({ page: 1, limit: 20 });

  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(ultimo()).toMatchObject({ page: 2, limit: 20 });
  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 21–40 de 57");
});

it("com o filtro de SLA ligado volta à página 1 e não anuncia total, porque a rota filtra o balde depois do corte", async () => {
  render(<RequestsTable />);
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(ultimo()).toMatchObject({ page: 2 });

  await escolherSla("Vencido");

  expect(ultimo()).toMatchObject({ page: 1, sla_bucket: "overdue" });
  expect(screen.queryByTestId("paginacao-resumo")).not.toBeInTheDocument();
  expect(screen.getByText("página 1")).toBeInTheDocument();
});

it("com o filtro de SLA ligado, 25 no total e 17 linhas na tela: o topo diz que o total é sem filtro em vez de fingir 25 filtradas", async () => {
  mocks.meta = { total: 25, page: 1, limit: 25, has_more: false };
  mocks.linhas = Array.from({ length: 17 }, (_, i) => pedidoOk(i + 1));
  render(<RequestsTable />);

  await escolherSla("OK");

  expect(ultimo()).toMatchObject({ sla_bucket: "ok" });
  expect(screen.getAllByRole("link", { name: "Ver" })).toHaveLength(17);
  const contador = screen.getByTestId("contador-de-solicitacoes");
  expect(contador).toHaveTextContent("25 solicitações no total (sem filtro de SLA)");
  expect(contador).not.toHaveTextContent(/^25 solicitações$/);
});

it("sem filtro de SLA o contador segue mostrando o total, sem o aviso", () => {
  mocks.meta = { total: 25, page: 1, limit: 20, has_more: true };
  render(<RequestsTable />);

  expect(screen.getByTestId("contador-de-solicitacoes")).toHaveTextContent(/^25 solicitações$/);
  expect(screen.queryByText(/sem filtro de SLA/)).not.toBeInTheDocument();
});

it("com o filtro de SLA ligado e uma única linha, o contador fica no singular e diz que o total é sem filtro", async () => {
  mocks.meta = { total: 1, page: 1, limit: 20, has_more: false };
  mocks.linhas = [pedidoOk(1)];
  render(<RequestsTable />);

  await escolherSla("OK");

  expect(screen.getAllByRole("link", { name: "Ver" })).toHaveLength(1);
  expect(screen.getByTestId("contador-de-solicitacoes")).toHaveTextContent(
    "1 solicitação no total (sem filtro de SLA)",
  );
});

it("com o filtro de SLA ligado e nenhuma linha, a lista fica vazia e o contador continua dizendo que o total é sem filtro", async () => {
  mocks.meta = { total: 25, page: 1, limit: 20, has_more: true };
  mocks.linhas = [];
  render(<RequestsTable />);

  await escolherSla("Vencido");

  expect(screen.queryAllByRole("link", { name: "Ver" })).toHaveLength(0);
  expect(screen.getByText("Nenhuma solicitação LGPD")).toBeInTheDocument();
  expect(screen.getByTestId("contador-de-solicitacoes")).toHaveTextContent(
    "25 solicitações no total (sem filtro de SLA)",
  );
});
