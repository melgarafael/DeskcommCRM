/**
 * O PASSO "VEJA ELE ATENDER" NÃO ATRIBUI AO PASSO ANTERIOR UM AVISO QUE ELE NÃO DEU (#6590).
 *
 * O agente chega aqui em rascunho por dois caminhos, e a tela não sabe qual:
 * - com número e sem chave de IA, o passo Treinar mostra o aviso de rascunho
 *   antes de avançar;
 * - sem número (a pessoa pulou o WhatsApp), `publishFirstVersion` devolve
 *   `no_channel` e o passo Treinar avança calado — de propósito, desde
 *   a14930d736.
 *
 * O quadro dizia "O passo anterior explicou o que falta", o que é falso no
 * segundo caminho, medido na bancada em instalação nova sem chave e sem
 * número. A frase tem de ser verdadeira nos dois.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TestarClient } from "@/app/onboarding/testar/_client";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/app/actions/onboarding/marcarTeste", () => ({
  marcarTesteFeito: vi.fn(),
  pularTeste: vi.fn(),
}));

describe("ensaio do onboarding: agente em rascunho", () => {
  it("não afirma que o passo anterior explicou o que falta (sem número, ele não explicou)", () => {
    render(<TestarClient nome="Ana" agenteId="ag-1" versaoId={null} />);

    const quadro = screen.getByRole("status");
    expect(quadro.textContent).toContain("Rascunho não responde mensagem");
    expect(quadro.textContent).not.toMatch(/passo anterior/i);
    expect(quadro.textContent).toContain("IA › Agentes");
  });
});
