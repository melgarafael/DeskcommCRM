import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Honorarios } from "./_client";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const currency = vi.hoisted(() => vi.fn());
const report = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: report }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useMoedaDaOrgAtiva: currency }));

function mount(orgCurrency: string) {
  report.mockClear();
  currency.mockReturnValue(orgCurrency);
  api.get.mockResolvedValue({ data: [] });
  api.post.mockClear().mockResolvedValue({ data: { id: "new" } });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Honorarios podeGerenciar />
    </QueryClientProvider>,
  );
}

function fill(field: string, value: string) {
  fireEvent.change(screen.getByTestId(`contrato-${field}`), { target: { value } });
}

describe.each(["fixo", "misto"])("%s contracts", (modelo) => {
  it.each([
    ["BRL", "1.300"],
    ["BRL", "1.300,00"],
    ["USD", "1,300"],
    ["USD", "1,300.00"],
  ])("submits the fixed amount in cents for %s %s", async (orgCurrency, amount) => {
    mount(orgCurrency);
    fill("modelo", modelo);
    fill("valor-fixo", amount);
    if (modelo === "misto") fill("percentual-exito", "12,5");

    const submit = screen.getByTestId("criar-contrato");
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    expect(api.post).toHaveBeenCalledWith(
      "/api/v1/honorarios/contratos",
      expect.objectContaining({
        modelo,
        valor_fixo_cents: 130000,
        percentual_exito: modelo === "misto" ? 12.5 : null,
      }),
    );
  });
});

it("requires a positive fixed amount only when the model calls for it", async () => {
  mount("BRL");
  const submit = screen.getByTestId("criar-contrato");
  for (const amount of ["", "0,00", "-10", "abc"]) {
    fill("valor-fixo", amount);
    expect(submit).toBeDisabled();
  }

  fill("modelo", "exito");
  fill("percentual-exito", "10");
  fireEvent.click(submit);
  await waitFor(() =>
    expect(api.post).toHaveBeenCalledWith(
      "/api/v1/honorarios/contratos",
      expect.objectContaining({ modelo: "exito", valor_fixo_cents: null, percentual_exito: 10 }),
    ),
  );
});

it("keeps a rejected contract for correction and clears it only after a successful retry", async () => {
  mount("BRL");
  api.post.mockRejectedValueOnce(new Error("Invalid lead"));
  const draft = {
    modelo: "misto",
    "valor-fixo": "1.300,00",
    "percentual-exito": "12,5",
    repasse: "20",
    "lead-id": "invalid",
  };
  for (const [key, value] of Object.entries(draft)) fill(key, value);
  const submit = screen.getByTestId("criar-contrato");
  fireEvent.click(submit);
  await waitFor(() => expect(report).toHaveBeenCalledOnce());
  for (const [key, value] of Object.entries(draft)) {
    expect(screen.getByTestId(`contrato-${key}`)).toHaveValue(value);
  }

  const lead = "11111111-1111-4111-8111-111111111111";
  fill("lead-id", lead);
  fireEvent.click(submit);
  await screen.findByTestId("criar-parcela");
  expect(api.post).toHaveBeenCalledTimes(2);
  expect(api.post).toHaveBeenLastCalledWith("/api/v1/honorarios/contratos", {
    lead_id: lead,
    modelo: "misto",
    valor_fixo_cents: 130000,
    percentual_exito: 12.5,
    repasse_advogado_pct: 20,
  });
  for (const key of ["valor-fixo", "percentual-exito", "repasse", "lead-id"]) {
    expect(screen.getByTestId(`contrato-${key}`)).toHaveValue("");
  }
});

it("locks the submitted draft while the server is saving it", async () => {
  mount("USD");
  const pending = Promise.withResolvers<{ data: { id: string } }>();
  api.post.mockReturnValueOnce(pending.promise);
  fill("modelo", "misto");
  fill("valor-fixo", "1,300");
  fill("percentual-exito", "10");
  fireEvent.click(screen.getByTestId("criar-contrato"));
  await waitFor(() => expect(screen.getByTestId("contrato-modelo")).toBeDisabled());
  for (const key of ["valor-fixo", "percentual-exito", "repasse", "lead-id"]) {
    expect(screen.getByTestId(`contrato-${key}`)).toBeDisabled();
  }
  expect(screen.getByTestId("contrato-valor-fixo")).toHaveValue("1,300");
  pending.resolve({ data: { id: "saved" } });
  await screen.findByTestId("criar-parcela");
  expect(screen.getByTestId("contrato-modelo")).toBeEnabled();
});
