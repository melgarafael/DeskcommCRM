import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { Comandas } from "@/app/app/comandas/_client";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

async function openSale() {
  const client = new QueryClient();
  const sale = { id: "sale", number: 1, status: "open", currency: "BRL", total_cents: 0 };
  const services = [
    { id: "cut", name: "Corte", default_price_cents: 4000 },
    { id: "color", name: "Tintura", default_price_cents: 15750 },
    { id: "extra", name: "Extra", default_price_cents: null },
  ];
  get.mockImplementation(async (path: string) => {
    if (path.includes("/comandas?")) return { data: [sale] };
    if (path.endsWith("/comandas/sale")) return { data: sale };
    if (path.endsWith("/tipos")) return { data: services };
    return { data: [] };
  });
  post.mockResolvedValue({ data: {} });

  render(
    <QueryClientProvider client={client}>
      <Comandas podeLancar podeEstornar={false} moedaDaOrg="BRL" />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByTestId("comanda-1"));
  await screen.findByRole("option", { name: "Corte" });
  const select = (value: string) =>
    fireEvent.change(screen.getByTestId("item-servico"), { target: { value } });
  return {
    select,
    price: screen.getByTestId("item-valor"),
    add: screen.getByTestId("incluir-item"),
  };
}

it("submits the price of the last selected service", async () => {
  const { select, price, add } = await openSale();
  select("cut");
  expect(price).toHaveValue("40.00");
  select("color");
  fireEvent.click(add);
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith("/api/v1/financeiro/comandas/sale/itens", {
      description: "Tintura",
      event_type_id: "color",
      quantity: 1,
      unit_price_cents: 15750,
    }),
  );
});

it.each(["extra", ""])("clears the suggested amount for an unpriced selection '%s'", async (id) => {
  const { select, price, add } = await openSale();
  select("cut");
  select(id);
  expect(price).toHaveValue("");
  expect(add).toBeDisabled();
});

it("keeps manual prices including zero until the operator clears or submits the item", async () => {
  const { select, price, add } = await openSale();
  fireEvent.change(price, { target: { value: "35,20" } });
  select("cut");
  expect(price).toHaveValue("35,20");
  fireEvent.change(price, { target: { value: "" } });
  select("color");
  expect(price).toHaveValue("157.50");
  fireEvent.change(price, { target: { value: "0" } });
  select("extra");
  expect(price).toHaveValue("0");
  fireEvent.click(add);
  await waitFor(() => expect(price).toHaveValue(""));
  select("cut");
  expect(price).toHaveValue("40.00");
});

it("lets the operator retry a failed bill read before showing its total", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const sale = { id: "sale", number: 1, status: "open", currency: "BRL", total_cents: 6000 };
  let failed = false;
  post.mockClear();
  get.mockImplementation(async (path: string) => {
    if (path.includes("/comandas?")) return { data: [sale] };
    if (path.endsWith("/comandas/sale")) {
      if (failed) return { data: sale };
      failed = true;
      throw new Error("timeout");
    }
    return { data: [] };
  });
  render(
    <QueryClientProvider client={client}>
      <Comandas podeLancar podeEstornar={false} moedaDaOrg="BRL" />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByTestId("comanda-1"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Não consegui carregar os dados agora.");
  expect(screen.queryByTestId("total-da-comanda")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByTestId("total-da-comanda")).toHaveTextContent("60,00");
  expect(post).not.toHaveBeenCalled();
});
