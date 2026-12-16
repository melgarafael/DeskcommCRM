import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { Comandas } from "@/app/app/comandas/_client";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

it("refreshes the pending list once and prevents resubmission until it arrives", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let finishRefresh!: () => void;
  const hold = new Promise<void>((resolve) => {
    finishRefresh = resolve;
  });
  const rows = ["a", "b"].map((appointment_id) => ({
    appointment_id,
    title: appointment_id,
    starts_at: "2026-09-01T10:00:00Z",
    contact_id: null,
    service_name: null,
    suggested_price_cents: 1000,
  }));
  let reads = 0;
  get.mockImplementation(async (path: string) => {
    if (path.endsWith("/formas_de_pagamento")) {
      return { data: [{ id: "pix", name: "Pix", account_id: "account" }] };
    }
    if (path.endsWith("/pendentes")) {
      if (++reads === 1) return { data: rows };
      await hold;
      return { data: rows.slice(1) };
    }
    return { data: [] };
  });
  post.mockResolvedValue({ data: { faturados: 1 } });
  render(
    <QueryClientProvider client={client}>
      <Comandas podeLancar podeEstornar={false} moedaDaOrg="BRL" />
    </QueryClientProvider>,
  );

  await screen.findByRole("option", { name: "Pix" });
  fireEvent.change(screen.getByTestId("forma-do-lote"), { target: { value: "pix" } });
  fireEvent.click(screen.getByTestId("pendente-a"));
  const submit = screen.getByTestId<HTMLButtonElement>("faturar-lote");
  fireEvent.click(submit);
  await waitFor(() => {
    expect(reads).toBeGreaterThan(1);
    expect(client.isMutating()).toBe(0);
  });
  expect.soft(reads).toBe(2);
  expect.soft(submit.disabled).toBe(true);
  fireEvent.click(submit);
  finishRefresh();
  await waitFor(() => expect(screen.queryByTestId("pendente-a")).toBeNull());
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId("pendente-b"));
  expect(submit.disabled).toBe(false);
  client.clear();
});
