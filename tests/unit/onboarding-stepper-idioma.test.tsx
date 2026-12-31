/**
 * O nome acessível do progresso do onboarding acompanha o idioma da tela.
 * O rótulo é a única descrição da lista para leitor de tela; texto fixo em
 * inglês deixava o restante do wizard localizado, mas não este controle.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Stepper } from "@/app/onboarding/_components/Stepper";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("next/navigation", () => ({ usePathname: () => "/onboarding/business" }));

afterEach(() => {
  vi.clearAllMocks();
});

function montar(locale: "pt-BR" | "es" | "en") {
  return render(
    <IdiomaProvider
      locale={locale}
      children={
        <Stepper
          passos={[
            { segmento: "business", rotulo: "Negócio", cumprido: false },
            { segmento: "team", rotulo: "Equipe", cumprido: false },
          ]}
        />
      }
    />,
  );
}

describe("Stepper do onboarding: nome acessível traduzido", () => {
  it("chama a lista de etapas em português", () => {
    montar("pt-BR");

    expect(screen.getByRole("list", { name: "Etapas da configuração" })).toBeInTheDocument();
  });

  it("chama a lista de etapas em espanhol", () => {
    montar("es");

    expect(screen.getByRole("list", { name: "Pasos de la configuración" })).toBeInTheDocument();
  });

  it("chama a lista de etapas em inglês, pelo catálogo", () => {
    montar("en");

    expect(screen.getByRole("list", { name: "Setup steps" })).toBeInTheDocument();
  });
});
