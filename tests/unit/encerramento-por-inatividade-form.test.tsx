/** O cartão "Encerrar por inatividade", em Configurações › Atendimento. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { patch } = vi.hoisted(() => ({ patch: vi.fn(async () => ({})) }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { EncerramentoPorInatividade } from "@/app/app/settings/atendimento/_encerramentoPorInatividade";

const botao = () => screen.getByRole("button", { name: "Salvar encerramento por inatividade" });
const prazo = () => screen.getByLabelText("Minutos sem resposta do cliente");

beforeEach(() => patch.mockClear());

describe("EncerramentoPorInatividade", () => {
  it("nasce desligado e grava a chave com o prazo escolhido", async () => {
    render(<EncerramentoPorInatividade ativo={false} minutos={30} podeMudar />);
    const chave = screen.getByRole("switch", { name: "Encerrar por inatividade" });
    expect(chave).not.toBeChecked();
    expect(botao()).toBeDisabled();

    fireEvent.click(chave);
    fireEvent.change(prazo(), { target: { value: "15" } });
    fireEvent.click(botao());
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/settings/encerramento-por-inatividade", { ativo: true, minutos: 15 }),
    );
  });

  it.each(["4", "10081", "", "7.5"])("prazo `%s` não pode ser salvo", (valor) => {
    render(<EncerramentoPorInatividade ativo minutos={30} podeMudar />);
    fireEvent.change(prazo(), { target: { value: valor } });
    expect(botao()).toBeDisabled();
  });

  it("quem não administra vê, mas não muda", () => {
    render(<EncerramentoPorInatividade ativo minutos={30} podeMudar={false} />);
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(prazo()).toBeDisabled();
  });
});
