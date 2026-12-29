import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { FormDaMono } from "./_form";

const fiscal = { ativa: false, item_nome: "Оплата замовлення", item_codigo: "1", taxas: [] };

beforeEach(() => {
  vi.clearAllMocks();
  api.put.mockResolvedValue({ data: {} });
});

describe("formulário do monobank", () => {
  it("salva o token e a fiscalização ligada, com os impostos em números", async () => {
    render(<FormDaMono inicial={{ conectada: false, fiscal }} />);

    await userEvent.type(screen.getByLabelText("Token do monobank"), "tok-123");
    await userEvent.click(screen.getByLabelText("Emitir cupom fiscal (ПРРО)"));
    await userEvent.type(screen.getByLabelText("Códigos de imposto do Checkbox"), "8, 12");
    await userEvent.click(screen.getByRole("button", { name: "Conectar monobank" }));

    expect(api.put).toHaveBeenCalledWith("/api/v1/integrations/monobank", {
      token: "tok-123",
      fiscal: { ...fiscal, ativa: true, taxas: [8, 12] },
    });
    await waitFor(() => expect((screen.getByLabelText("Token do monobank") as HTMLInputElement).value).toBe(""));
  });

  it("conectada: salvar sem token mantém o gravado", async () => {
    render(<FormDaMono inicial={{ conectada: true, fiscal }} />);

    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    expect(api.put).toHaveBeenCalledWith("/api/v1/integrations/monobank", { fiscal });
  });

  it("mostra a recusa do servidor", async () => {
    api.put.mockRejectedValue(new Error("O monobank recusou o token."));
    render(<FormDaMono inicial={{ conectada: false, fiscal }} />);

    await userEvent.type(screen.getByLabelText("Token do monobank"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Conectar monobank" }));

    expect((await screen.findByRole("alert")).textContent).toContain("O monobank recusou o token.");
  });
});
