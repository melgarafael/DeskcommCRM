import { cleanup, render, screen } from "@testing-library/react";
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
});
