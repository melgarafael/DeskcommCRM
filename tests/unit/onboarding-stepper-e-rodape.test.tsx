/**
 * Estrutura e acessibilidade do indicador de etapas e do rodapé de ações do
 * onboarding. O indicador é UMA lista só (muda de desenho por CSS), com
 * `aria-current="step"` na etapa da rota; o rodapé põe a ação secundária antes
 * da primária no DOM (ordem de tab) e some quando não há ação.
 */
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OnboardingActions } from "@/app/onboarding/_components/OnboardingActions";
import { Stepper } from "@/app/onboarding/_components/Stepper";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("next/navigation", () => ({ usePathname: () => "/onboarding/setup-ai" }));

afterEach(() => vi.clearAllMocks());

const PASSOS = [
  { segmento: "welcome", rotulo: "Seu negócio", cumprido: true },
  { segmento: "connect-whatsapp", rotulo: "O telefone dele", cumprido: true },
  { segmento: "setup-ai", rotulo: "Treinar", cumprido: false },
  { segmento: "invite-team", rotulo: "Quem trabalha com ele", cumprido: false },
];

function montar() {
  return render(
    <IdiomaProvider locale="pt-BR">
      <Stepper passos={PASSOS} />
    </IdiomaProvider>,
  );
}

describe("Stepper do onboarding", () => {
  it("é uma navegação rotulada com uma lista de etapas", () => {
    montar();
    const nav = screen.getByRole("navigation", { name: "Etapas da configuração" });
    const lista = within(nav).getByRole("list", { name: "Etapas da configuração" });
    expect(within(lista).getAllByRole("listitem")).toHaveLength(PASSOS.length);
  });

  it("marca só a etapa da rota com aria-current=step", () => {
    montar();
    const itens = screen.getAllByRole("listitem");
    const atuais = itens.filter((li) => li.getAttribute("aria-current") === "step");
    expect(atuais).toHaveLength(1);
    expect(atuais[0]).toHaveTextContent("Treinar");
  });

  it("diz em que etapa a pessoa está, para o celular", () => {
    montar();
    const progresso = screen.getByTestId("progresso-do-onboarding");
    expect(progresso).toHaveTextContent("Etapa 3 de 4");
    expect(progresso).toHaveTextContent("Treinar");
  });

  it("mantém todos os rótulos no DOM e avisa as etapas concluídas", () => {
    montar();
    for (const p of PASSOS) expect(screen.getAllByText(p.rotulo, { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getAllByText("(Concluída)")).toHaveLength(2);
  });
});

describe("OnboardingActions", () => {
  it("põe a secundária antes da primária no DOM", () => {
    render(
      <OnboardingActions secondary={<button type="button">Pular</button>}>
        <button type="button">Continuar</button>
      </OnboardingActions>,
    );
    const botoes = screen.getAllByRole("button");
    expect(botoes.map((b) => b.textContent)).toEqual(["Pular", "Continuar"]);
  });

  it("empilha no celular na ordem do DOM, sem inverter a ordem visual", () => {
    render(
      <OnboardingActions secondary={<button type="button">Pular</button>}>
        <button type="button">Já conectei</button>
        <button type="button">Conectar</button>
      </OnboardingActions>,
    );
    const rodape = screen.getByTestId("onboarding-acoes");
    // Ordem de Tab e de leitura = ordem visual (WCAG 2.4.3 e 1.3.2).
    expect(rodape.innerHTML).not.toContain("flex-col-reverse");
    expect(rodape.className).toContain("flex-col");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Pular",
      "Já conectei",
      "Conectar",
    ]);
  });

  it("aceita só a primária", () => {
    render(
      <OnboardingActions>
        <button type="button">Continuar</button>
      </OnboardingActions>,
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});
