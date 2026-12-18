import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  definir: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/app/actions/settings/definirNotaDaEquipeDaEmpresa", () => ({
  definirNotaDaEquipeDaEmpresa: deps.definir,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: deps.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: deps.success, error: deps.error } }));

import { InterruptorNotaDaEquipe } from "./_nota-da-equipe";

const ROTULO = "Dar nota às conversas da equipe";

beforeEach(() => {
  vi.clearAllMocks();
  deps.definir.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe("a chave da nota nas conversas da equipe na tela de Automações (#5348)", () => {
  it("nasce desligada e grava o valor da empresa no clique", async () => {
    render(<InterruptorNotaDaEquipe ligado={false} idioma="pt-BR" teto={100} />);
    const chave = screen.getByRole("switch", { name: ROTULO });
    expect(chave.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/lê até 100 conversas por dia/)).toBeTruthy();

    fireEvent.click(chave);
    await waitFor(() => expect(deps.definir).toHaveBeenCalledWith(true));
    expect(deps.refresh).toHaveBeenCalled();
  });

  it("com a chave ligada, desligar grava false e o texto fala do custo de IA", async () => {
    render(<InterruptorNotaDaEquipe ligado idioma="pt-BR" teto={100} />);
    const chave = screen.getByRole("switch", { name: ROTULO });
    expect(chave.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/Cada leitura gasta IA/)).toBeTruthy();

    fireEvent.click(chave);
    await waitFor(() => expect(deps.definir).toHaveBeenCalledWith(false));
  });

  it("explica em espanhol quando o idioma é es", () => {
    render(<InterruptorNotaDaEquipe ligado={false} idioma="es" teto={100} />);
    expect(
      screen.getByRole("switch", { name: "Puntuar las conversaciones del equipo" }),
    ).toBeTruthy();
    expect(screen.getByText(/lee hasta 100 conversaciones por día/)).toBeTruthy();
  });
});
