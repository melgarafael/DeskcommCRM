import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { Faturamento } from "./_client";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.get).mockImplementation(async (url) => {
    if (url.startsWith("/api/v1/reports/comercial")) return { data: { sem_dados: true } };
    if (url === "/api/v1/financeiro/catalogo/contas") return { data: [{ id: "account-1", name: "Caixa" }] };
    if (url.startsWith("/api/v1/reports/financeiro")) return { data: null };
    return { data: [] };
  });
  vi.mocked(apiClient.post).mockReset();
});

async function enterExpense() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Faturamento podeLancar moedaDaOrg="BRL" /></QueryClientProvider>);
  await screen.findByRole("option", { name: "Caixa" });
  fireEvent.change(screen.getByTestId("lancamento-conta"), { target: { value: "account-1" } });
  fireEvent.change(screen.getByTestId("lancamento-descricao"), { target: { value: "Office rent" } });
  fireEvent.change(screen.getByTestId("lancamento-valor"), { target: { value: "125,50" } });
  return {
    description: screen.getByTestId("lancamento-descricao"),
    amount: screen.getByTestId("lancamento-valor"),
    submit: screen.getByTestId("incluir-lancamento"),
  };
}

describe("manual financial entries", () => {
  it("retains the expense draft when creation fails and allows a retry", async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("database unavailable"));
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { id: "created" } });
    const { description, amount, submit } = await enterExpense();

    fireEvent.click(submit);
    await waitFor(() => expect(showApiError).toHaveBeenCalled());
    expect(description).toHaveValue("Office rent");
    expect(amount).toHaveValue("125,50");
    await waitFor(() => expect(submit).toBeEnabled());

    fireEvent.click(submit);
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiClient.post).mock.calls[0]).toEqual(vi.mocked(apiClient.post).mock.calls[1]);
    await waitFor(() => expect(description).toHaveValue(""));
    expect(amount).toHaveValue("");
  });

  it("keeps a pending entry visible and guards against a repeated submission", async () => {
    let complete!: (response: { data: { id: string } }) => void;
    vi.mocked(apiClient.post).mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    const { description, amount, submit } = await enterExpense();

    fireEvent.click(submit);
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(1));
    expect(description).toHaveValue("Office rent");
    expect(amount).toHaveValue("125,50");
    expect(submit).toBeDisabled();
    expect(description).toBeDisabled();
    const form = submit.closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    expect(apiClient.post).toHaveBeenCalledTimes(1);

    await act(async () => complete({ data: { id: "created" } }));
    await waitFor(() => expect(description).toHaveValue(""));
    expect(amount).toHaveValue("");
    expect(screen.getByTestId("lancamento-conta")).toHaveValue("account-1");
  });
});
