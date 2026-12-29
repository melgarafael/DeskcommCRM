import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AtendenteRemovePessoaSemContato } from "./_atendenteRemovePessoaSemContato";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/actions/settings/definirAtendenteRemovePessoaSemContato", () => ({
  definirAtendenteRemovePessoaSemContato: vi.fn(),
}));

afterEach(cleanup);

// A opção não tem guarda que a restrinja à pessoa que ficou sem contato por
// acaso (nada nos dados distingue os dois casos). Por isso o texto tem de dizer
// o poder inteiro a quem liga: se ele voltar a falar só do "último contato",
// o administrador liga sem saber o que deu.
describe("opção 'Atendente pode remover a pessoa que ficou sem contato' (#6399)", () => {
  it("diz a quem liga que dá aos atendentes o poder de excluir pessoas", () => {
    render(<AtendenteRemovePessoaSemContato ligada={false} idioma="pt-BR" podeMudar />);
    const ajuda = screen.getByText(/Ligar esta opção/);
    expect(ajuda.textContent).toContain("poder de excluir pessoas");
    expect(ajuda.textContent).toContain("qualquer pessoa desta empresa");
    expect(ajuda.textContent).toContain("registrada na auditoria");
  });

  it("ligada, o estado diz que os atendentes podem excluir pessoas", () => {
    render(<AtendenteRemovePessoaSemContato ligada idioma="pt-BR" podeMudar />);
    expect(screen.getByTestId("atendente-remove-pessoa-estado").textContent).toContain(
      "os atendentes podem excluir pessoas",
    );
  });

  it("em inglês diz o mesmo poder", () => {
    render(<AtendenteRemovePessoaSemContato ligada idioma="en" podeMudar />);
    expect(screen.getByText(/power to delete people/).textContent).toContain("any person in this company");
    expect(screen.getByTestId("atendente-remove-pessoa-estado").textContent).toContain("agents can delete people");
  });
});
