import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/actions/settings/updatePercentualDeIndicacao", () => ({
  updatePercentualDeIndicacao: vi.fn(),
}));

import { IndicacoesDaCobranca } from "./_indicacoes";

afterEach(cleanup);

/**
 * #6442, saída 1 — a aba Indicações mostra o campo «Comissão de indicação (%)»
 * com o percentual em vigor na instalação, mesmo quando ainda não há nenhuma
 * indicação registrada (o campo é da instalação, não de uma linha da tabela).
 */
describe("Cobrança › Indicações: Comissão de indicação (%)", () => {
  it("mostra o campo com o percentual em vigor, mesmo sem indicações", () => {
    render(
      <IndicacoesDaCobranca
        indicacoes={[]}
        base="https://crm.exemplo.com"
        idioma="pt-BR"
        percentualDeComissao={15}
      />,
    );

    const campo = screen.getByLabelText("Comissão de indicação (%)");
    expect(campo).toHaveValue(15);
  });

  it("com o padrão, o campo nasce em 20", () => {
    render(
      <IndicacoesDaCobranca
        indicacoes={null}
        base="https://crm.exemplo.com"
        idioma="pt-BR"
        percentualDeComissao={20}
      />,
    );

    expect(screen.getByLabelText("Comissão de indicação (%)")).toHaveValue(20);
  });

  it("fora da faixa: o botão desabilita e a mensagem diz o que vale", () => {
    render(
      <IndicacoesDaCobranca
        indicacoes={[]}
        base="https://crm.exemplo.com"
        idioma="pt-BR"
        percentualDeComissao={20}
      />,
    );
    const campo = screen.getByLabelText("Comissão de indicação (%)");
    const botao = screen.getByRole("button", { name: "Salvar percentual" });
    expect(screen.queryByText("Use um número inteiro de 0 a 100.")).toBeNull();

    for (const invalido of ["101", "-1", "12.5", ""]) {
      fireEvent.change(campo, { target: { value: invalido } });
      expect(screen.getByText("Use um número inteiro de 0 a 100."), invalido).toBeTruthy();
      expect(botao.hasAttribute("disabled"), invalido).toBe(true);
      expect(campo.getAttribute("aria-invalid"), invalido).toBe("true");
    }

    fireEvent.change(campo, { target: { value: "15" } });
    expect(screen.queryByText("Use um número inteiro de 0 a 100.")).toBeNull();
    expect(botao.hasAttribute("disabled")).toBe(false);
  });
});
