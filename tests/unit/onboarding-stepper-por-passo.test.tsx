/**
 * O indicador de etapas para CADA passo do wizard: etapa atual, concluídas
 * (ícone + "(Concluída)" para leitor de tela), barra de progresso do celular e
 * a rota que não está na lista (passo desligado na instalação, tela final).
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Stepper } from "@/app/onboarding/_components/Stepper";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const rota = vi.hoisted(() => ({ atual: "/onboarding/welcome" }));
vi.mock("next/navigation", () => ({ usePathname: () => rota.atual }));

afterEach(cleanup);

const SEGMENTOS = ["welcome", "connect-whatsapp", "setup-ai", "funil", "invite-team"];
const ROTULOS = ["Seu negócio", "O telefone dele", "Treinar", "Funil", "Equipe"];

function montar(cumpridos: boolean[], caminho: string) {
  rota.atual = caminho;
  const passos = SEGMENTOS.map((segmento, i) => ({
    segmento,
    rotulo: ROTULOS[i]!,
    cumprido: cumpridos[i] ?? false,
  }));
  return render(
    <IdiomaProvider locale="pt-BR">
      <Stepper passos={passos} />
    </IdiomaProvider>,
  );
}

describe("Stepper em cada passo", () => {
  it.each(SEGMENTOS.map((s, i) => [s, i] as const))(
    "em /onboarding/%s só a etapa %i (base 0) é a atual",
    (segmento, i) => {
      montar([], `/onboarding/${segmento}`);
      const itens = screen.getAllByRole("listitem");
      itens.forEach((li, j) => {
        if (j === i) expect(li).toHaveAttribute("aria-current", "step");
        else expect(li).not.toHaveAttribute("aria-current");
      });
      const progresso = screen.getByTestId("progresso-do-onboarding");
      expect(progresso).toHaveTextContent(`Etapa ${i + 1} de ${SEGMENTOS.length}`);
      expect(progresso).toHaveTextContent(ROTULOS[i]!);
      const barra = progresso.querySelector<HTMLElement>("[aria-hidden] > div")!;
      expect(barra.style.width).toBe(`${((i + 1) / SEGMENTOS.length) * 100}%`);
    },
  );

  it("marca como concluídas só as cumpridas (não as anteriores à atual)", () => {
    // Pulou o telefone: está antes da atual, mas NÃO está cumprido.
    montar([true, false, false, false, false], "/onboarding/setup-ai");
    const itens = screen.getAllByRole("listitem");
    expect(within(itens[0]!).getByText("(Concluída)")).toBeInTheDocument();
    expect(within(itens[1]!).queryByText("(Concluída)")).toBeNull();
    expect(screen.getAllByText("(Concluída)")).toHaveLength(1);
  });

  it("a etapa atual não aparece como concluída, mesmo cumprida", () => {
    montar([true, true, true, false, false], "/onboarding/setup-ai");
    const atual = screen.getAllByRole("listitem")[2]!;
    expect(atual).toHaveAttribute("aria-current", "step");
    expect(within(atual).queryByText("(Concluída)")).toBeNull();
    expect(screen.getAllByText("(Concluída)")).toHaveLength(2);
  });

  it("concluída tem ícone (svg) e pendente mostra o número", () => {
    montar([true, false, false, false, false], "/onboarding/setup-ai");
    const itens = screen.getAllByRole("listitem");
    expect(itens[0]!.querySelector("svg")).not.toBeNull();
    expect(itens[1]!).toHaveTextContent("2");
    expect(itens[1]!.querySelector("svg")).toBeNull();
  });

  it("rota fora da lista (passo desligado ou tela final): sem etapa atual e sem bloco de progresso", () => {
    montar([true, true, true, true, true], "/onboarding/connect-nuvemshop");
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    for (const li of screen.getAllByRole("listitem"))
      expect(li).not.toHaveAttribute("aria-current");
    expect(screen.queryByTestId("progresso-do-onboarding")).toBeNull();
    expect(screen.getAllByText("(Concluída)")).toHaveLength(5);
  });

  it("a navegação continua rotulada e a lista é única", () => {
    montar([], "/onboarding/funil");
    expect(screen.getAllByRole("navigation", { name: "Etapas da configuração" })).toHaveLength(1);
    expect(screen.getAllByRole("list")).toHaveLength(1);
  });

  it("em espanhol, o texto de progresso e o rótulo da navegação são traduzidos", () => {
    rota.atual = "/onboarding/welcome";
    render(
      <IdiomaProvider locale="es">
        <Stepper passos={[{ segmento: "welcome", rotulo: "Seu negócio", cumprido: false }]} />
      </IdiomaProvider>,
    );
    expect(
      screen.getByRole("navigation", { name: "Pasos de la configuración" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("progresso-do-onboarding")).toHaveTextContent("Etapa 1 de 1");
  });
});
