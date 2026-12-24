import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Honorarios } from "./_client";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const currency = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useMoedaDaOrgAtiva: currency }));

function mount(orgCurrency: string) {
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
