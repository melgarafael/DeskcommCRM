/**
 * Trocar a credencial com OUTRO número substitui o que está em produção.
 *
 * A tela pedia o ID, a conta e o token e enviava direto. Quem preenchia com um
 * segundo número, pensando em adicionar, substituía o que já atendia. O aviso
 * fica sempre visível quando há um número conectado, e a confirmação só aparece
 * quando o ID informado é outro. Trocar o token do mesmo número segue sem pergunta.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const conectar = vi.fn();

vi.mock("@/hooks/channels/useOfficialChannel", () => ({
  useOfficialChannel: () => ({
    isPending: false,
    data: {
      data: {
        connected: true,
        hasToken: true,
        phoneNumberId: "111",
        wabaId: "222",
        endpoint: null,
        displayName: "Loja",
        phoneNumber: "+55 11 99999-0000",
        status: "ativo",
        webhook: null,
        webhookRegistro: null,
      },
    },
  }),
  useConnectOfficialChannel: () => ({ mutateAsync: conectar, isPending: false }),
  useRegistrarWebhookOficial: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { CanalOficialClient } from "@/components/connections/CanalOficialClient";

afterEach(() => {
  cleanup();
  conectar.mockReset();
});

function preencher(id: string) {
  fireEvent.change(screen.getByLabelText("ID do número de telefone"), { target: { value: id } });
  fireEvent.change(screen.getByLabelText("ID da conta do WhatsApp Business"), {
    target: { value: "333" },
  });
  fireEvent.change(screen.getByLabelText("Token de acesso"), { target: { value: "EAAG" } });
}

describe("troca de credencial do canal oficial", () => {
  it("mostra o aviso e só confirma quando o ID é de outro número", () => {
    render(<CanalOficialClient />);

    expect(screen.getByTestId("aviso-troca-de-numero")).toBeTruthy();
    expect(screen.queryByTestId("confirma-troca-de-numero")).toBeNull();

    preencher("999");

    const confirmacao = screen.getByTestId("confirma-troca-de-numero");
    expect(confirmacao.textContent).toContain("111");
    expect(confirmacao.textContent).toContain("999");
    expect(confirmacao.textContent).not.toMatch(/\{atual\}|\{novo\}/);
    expect(screen.getByTestId("btn-conectar").textContent).toBe(
      "Substituir o número em produção",
    );
  });

  it("não pede confirmação para trocar o token do mesmo número", () => {
    render(<CanalOficialClient />);

    preencher("111");

    expect(screen.queryByTestId("confirma-troca-de-numero")).toBeNull();
    expect(screen.getByTestId("btn-conectar").textContent).toBe("Validar e conectar");
  });
});
