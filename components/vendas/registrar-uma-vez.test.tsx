/**
 * DOIS CLIQUES NO MESMO INSTANTE GRAVAM UMA VENDA.
 *
 * `isPending` só muda no próximo render: sem uma trava imediata, o segundo
 * clique do mesmo tick ainda enxerga o botão liberado.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ registrar: vi.fn(() => new Promise<never>(() => {})) }));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/vendas/useVendasRegistradas", () => ({
  useRegistrarVenda: () => ({ mutateAsync: estado.registrar, isPending: false }),
}));

import { RegistrarVendaDialog } from "./RegistrarVendaDialog";

describe("RegistrarVendaDialog — uma venda por vez", () => {
  it("dois cliques antes do próximo render chamam o registro uma vez", () => {
    render(
      <RegistrarVendaDialog open onOpenChange={() => {}} leadId="22222222-2222-4222-8222-222222222222" />,
    );
    fireEvent.change(screen.getByLabelText("Valor"), { target: { value: "180,00" } });
    const botao = screen.getByTestId("salvar-venda");

    act(() => {
      botao.click();
      botao.click();
    });

    expect(estado.registrar).toHaveBeenCalledTimes(1);
  });
});
