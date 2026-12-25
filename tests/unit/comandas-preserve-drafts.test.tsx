import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { Comandas } from "@/app/app/comandas/_client";

const { get, post, showApiError } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  showApiError: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError }));

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  showApiError.mockReset();
});

function renderBills(status: "open" | "finalized") {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const bills = [1, 2].map((number) => ({
    id: `bill-${number}`,
    number,
    status,
    currency: "BRL",
    total_cents: 5000,
    reversed_at: null,
  }));
  get.mockImplementation(async (path: string) => {
    if (path.includes("/comandas?")) return { data: bills };
    if (path.endsWith("/tipos")) {
      return { data: [{ id: "color", name: "Tintura", default_price_cents: 15750 }] };
    }
    return { data: bills.find((bill) => path.endsWith(`/comandas/${bill.id}`)) ?? [] };
  });
  render(
    <QueryClientProvider client={client}>
      <Comandas podeLancar podeEstornar moedaDaOrg="BRL" />
    </QueryClientProvider>,
  );
}

async function openBill(number: number) {
  fireEvent.click(await screen.findByTestId(`comanda-${number}`));
  await screen.findByRole("heading", { name: `Comanda #${number}` });
}

const description = "Tintura, serviço adicional";
const reason = "Pagamento duplicado no balcão";

function change(id: string, value: string) {
  fireEvent.change(screen.getByTestId(id), { target: { value } });
}

async function fillItem(itemDescription = description) {
  await screen.findByRole("option", { name: "Tintura" });
  change("item-servico", "color");
  change("item-descricao", itemDescription);
  change("item-valor", "175,25");
}

function expectItem(itemDescription: string) {
  expect(screen.getByTestId("item-servico")).toHaveValue("color");
  expect(screen.getByTestId("item-descricao")).toHaveValue(itemDescription);
  expect(screen.getByTestId("item-valor")).toHaveValue("175,25");
}

function pendingWrite() {
  let finish: () => void = () => {};
  post.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ data: { id: "written" } });
  }));
  return async () => {
    await act(async () => finish());
  };
}

it("retains a rejected item draft, retries the same payload, and clears after success", async () => {
  post.mockRejectedValueOnce(new Error("item not written")).mockResolvedValueOnce({ data: { id: "item" } });
  renderBills("open");
  await openBill(1);
  await fillItem();
  const include = screen.getByTestId("incluir-item");
  fireEvent.click(include);
  await waitFor(() => expect(showApiError).toHaveBeenCalledTimes(1));
  expectItem(description);
  await waitFor(() => expect(include).toBeEnabled());
  fireEvent.click(include);

  const payload = { event_type_id: "color", description, unit_price_cents: 17525, quantity: 1 };
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(post).toHaveBeenNthCalledWith(1, "/api/v1/financeiro/comandas/bill-1/itens", payload);
  expect(post).toHaveBeenNthCalledWith(2, "/api/v1/financeiro/comandas/bill-1/itens", payload);
  await waitFor(() => expect(screen.getByTestId("item-descricao")).toHaveValue(""));
  expect(screen.getByTestId("item-servico")).toHaveValue("");
  expect(screen.getByTestId("item-valor")).toHaveValue("");
  expect(include).toBeDisabled();
});

it("retains a rejected reversal reason, retries it, and clears after success", async () => {
  post.mockRejectedValueOnce(new Error("reversal not written")).mockResolvedValueOnce({ data: { id: "reversal" } });
  renderBills("finalized");
  await openBill(1);
  change("motivo-do-estorno", reason);
  const reverse = screen.getByTestId("estornar-comanda");
  fireEvent.click(reverse);
  await waitFor(() => expect(showApiError).toHaveBeenCalledTimes(1));
  expect(screen.getByTestId("motivo-do-estorno")).toHaveValue(reason);
  await waitFor(() => expect(reverse).toBeEnabled());
  fireEvent.click(reverse);

  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(post).toHaveBeenNthCalledWith(1, "/api/v1/financeiro/comandas/bill-1/estornar", { reason });
  expect(post).toHaveBeenNthCalledWith(2, "/api/v1/financeiro/comandas/bill-1/estornar", { reason });
  await waitFor(() => expect(screen.getByTestId("motivo-do-estorno")).toHaveValue(""));
  expect(reverse).toBeDisabled();
});

it("preserves item edits typed while the previous write is pending", async () => {
  const finish = pendingWrite();
  renderBills("open");
  await openBill(1);
  await fillItem();
  const include = screen.getByTestId("incluir-item");
  fireEvent.click(include);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expectItem(description);
  change("item-descricao", "New item draft");
  await finish();
  await waitFor(() => expect(include).toBeEnabled());
  expectItem("New item draft");
});

it("preserves a newer reversal reason after the pending write succeeds", async () => {
  const finish = pendingWrite();
  renderBills("finalized");
  await openBill(1);
  change("motivo-do-estorno", reason);
  const reverse = screen.getByTestId("estornar-comanda");
  fireEvent.click(reverse);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(screen.getByTestId("motivo-do-estorno")).toHaveValue(reason);
  change("motivo-do-estorno", "New reversal draft");
  await finish();
  await waitFor(() => expect(reverse).toBeEnabled());
  expect(screen.getByTestId("motivo-do-estorno")).toHaveValue("New reversal draft");
});

it("keeps a different bill's draft when an earlier bill's item write completes", async () => {
  const finish = pendingWrite();
  renderBills("open");
  await openBill(2);
  await openBill(1);
  await fillItem();
  fireEvent.click(screen.getByTestId("incluir-item"));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  await openBill(2);
  await fillItem("Draft for bill #2");
  await finish();
  await waitFor(() => expect(screen.getByTestId("incluir-item")).toBeEnabled());
  expectItem("Draft for bill #2");
});
