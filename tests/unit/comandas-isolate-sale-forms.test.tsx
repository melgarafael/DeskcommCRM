import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { Comandas } from "@/app/app/comandas/_client";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

async function openPair(status: "open" | "finalized") {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const sales = [1, 2].map((number) => ({
    id: `sale-${number}`,
    number,
    status,
    contact_id: `customer-${number}`,
    currency: "BRL",
    total_cents: 5000,
  }));
  get.mockImplementation(async (path: string) => {
    if (path.includes("/comandas?")) return { data: sales };
    if (path.endsWith("/formas_de_pagamento")) {
      return { data: [{ id: "pix", name: "Pix", account_id: "account" }] };
    }
    const sale = sales.find((s) => path.endsWith(`/${s.id}`));
    return { data: sale ?? [] };
  });

  render(
    <QueryClientProvider client={client}>
      <Comandas podeLancar podeEstornar moedaDaOrg="BRL" />
    </QueryClientProvider>,
  );

  const open = async (number: number) => {
    fireEvent.click(await screen.findByTestId(`comanda-${number}`));
    await screen.findByRole("heading", { name: `Comanda #${number}` });
  };
  // Visit #2 first so returning to it skips the loading state that unmounts the forms.
  await open(2);
  await open(1);
  return () => open(2);
}

it("starts with empty item, payment and loyalty fields when switching to a cached sale", async () => {
  const switchBack = await openPair("open");
  const fields = [
    ["item-descricao", "Corte"],
    ["item-valor", "40"],
    ["forma-de-pagamento", "pix"],
    ["pontos-de-fidelidade", "8"],
  ] as const;
  for (const [id, value] of fields) {
    fireEvent.change(screen.getByTestId(id), { target: { value } });
  }
  expect(screen.getByTestId("incluir-item")).toBeEnabled();
  expect(screen.getByTestId("finalizar-comanda")).toBeEnabled();

  await switchBack();
  for (const [id] of fields) expect(screen.getByTestId(id)).toHaveValue("");
  expect(screen.getByTestId("incluir-item")).toBeDisabled();
  expect(screen.getByTestId("finalizar-comanda")).toBeDisabled();
});

it("requires a fresh reversal reason for another finalized sale", async () => {
  const switchBack = await openPair("finalized");
  fireEvent.change(screen.getByTestId("motivo-do-estorno"), {
    target: { value: "Incorrect item" },
  });
  expect(screen.getByTestId("estornar-comanda")).toBeEnabled();

  await switchBack();
  expect(screen.getByTestId("motivo-do-estorno")).toHaveValue("");
  expect(screen.getByTestId("estornar-comanda")).toBeDisabled();
});
