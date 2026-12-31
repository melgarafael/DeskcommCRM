/**
 * Recusa da rota ao cadastrar número (ex.: 422 trunk_not_configured) não pode
 * virar rejeição não tratada no navegador: o aviso já sai pelo `onError` do
 * hook, e o `handleCreate` precisa engolir a promessa rejeitada.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mutateAsync = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })), post: vi.fn(), patch: vi.fn() },
}));
vi.mock("@/hooks/telefonia/usePhoneNumbers", () => ({
  usePhoneNumbers: () => ({ data: [], isLoading: false }),
  useCreatePhoneNumber: () => ({ mutateAsync, isPending: false }),
  useUpdatePhoneNumber: () => ({ mutate: vi.fn() }),
}));

import { TelefoniaClient } from "./TelefoniaClient";

describe("TelefoniaClient — cadastro recusado", () => {
  afterEach(() => {
    mutateAsync.mockReset();
  });

  it("não deixa a recusa da rota escapar como rejeição não tratada", async () => {
    mutateAsync.mockRejectedValue(new Error("recusa da rota"));
    const naoTratada = vi.fn();
    process.on("unhandledRejection", naoTratada);

    try {
      const qc = new QueryClient();
      render(
        <QueryClientProvider client={qc}>
          <TelefoniaClient podeCriarAgente={false} />
        </QueryClientProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: /Novo número/ }));
      const campo = screen.getAllByRole("textbox")[0]!;
      fireEvent.change(campo, { target: { value: "+5511999999999" } });
      fireEvent.click(screen.getByRole("button", { name: "Cadastrar" }));

      await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(naoTratada).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", naoTratada);
    }
  });
});

/**
 * O nome de cada campo da janela "Novo número" está ligado ao campo (#7136):
 * clicar nele leva ao campo, e o leitor de tela o anuncia pelo nome.
 */
describe("TelefoniaClient — nomes dos campos de «Novo número»", () => {
  beforeEach(() => {
    // O jsdom não implementa o que a lista do Radix chama ao abrir.
    Element.prototype.scrollIntoView = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TelefoniaClient podeCriarAgente={false} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Novo número/ }));
  });

  afterEach(cleanup);

  it.each([["Número (E.164)"], ["Rótulo (opcional)"]])(
    "clicar em «%s» põe o cursor no campo",
    async (nome) => {
      const campo = screen.getByLabelText(nome);
      expect(campo.tagName).toBe("INPUT");

      await userEvent.click(screen.getByText(nome));
      expect(document.activeElement).toBe(campo);
    },
  );

  it.each([["Modo de atendimento"], ["Agente de voz"]])(
    "clicar em «%s» leva à lista",
    async (nome) => {
      const lista = screen.getByLabelText(nome);
      expect(lista.getAttribute("role")).toBe("combobox");
      expect(lista.getAttribute("aria-expanded")).toBe("false");

      await userEvent.click(screen.getByText(nome));
      expect(lista.getAttribute("aria-expanded")).toBe("true");
    },
  );
});
