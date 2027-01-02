// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TEXTOS_HOTELARIA } from "@/lib/i18n/hotelaria";
import en from "@/lib/i18n/traducoes/en.json";
import fr from "@/lib/i18n/traducoes/fr.json";
import uk from "@/lib/i18n/traducoes/uk.json";
import type { PainelDoDia } from "@/lib/hotelaria/painel";

import { PainelDoDiaNaTela } from "./PainelDoDiaNaTela";

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (chave: string) => chave,
}));

function painelBase(satisfacaoPorHotel: PainelDoDia["satisfacaoPorHotel"]): PainelDoDia {
  return {
    chegadasHoje: [],
    hospedados: [],
    saidasHoje: [],
    proximos7Dias: [],
    semContatoAlcancavel: [],
    satisfacaoPorHotel,
    conexoes: [
      {
        propriedade_id: "h1",
        nome: "Hotel Centro",
        estado: "recebendo",
        falhas_seguidas: 0,
      },
    ],
  } as unknown as PainelDoDia;
}

describe("PainelDoDiaNaTela — singular e plural da satisfação (#7553)", () => {
  it("mostra 'sem respostas', '1 resposta' no singular e '{n} respostas' no plural", () => {
    render(
      <PainelDoDiaNaTela
        podeConfigurar={false}
        painel={painelBase([
          { propriedade_id: "h1", nome: "Hotel Zero", media: null, respostas: 0 },
          { propriedade_id: "h2", nome: "Hotel Um", media: 4.5, respostas: 1 },
          { propriedade_id: "h3", nome: "Hotel Três", media: 4.2, respostas: 3 },
        ])}
      />,
    );

    expect(screen.getByText("sem respostas")).toBeInTheDocument();
    expect(screen.getByText("4,5 de 5 · 1 resposta")).toBeInTheDocument();
    expect(screen.getByText("4,2 de 5 · 3 respostas")).toBeInTheDocument();
    expect(screen.queryByText(/1 respostas/)).not.toBeInTheDocument();
  });

  it("tem traduções de singular e plural nos quatro catálogos extras (es, en, fr, uk)", () => {
    expect(TEXTOS_HOTELARIA["{media} de 5 · 1 resposta"]?.es).toBe("{media} de 5 · 1 respuesta");
    expect((en as Record<string, string>)["{media} de 5 · 1 resposta"]).toBe("{media} out of 5 · 1 response");
    expect((en as Record<string, string>)["{media} de 5 · {n} respostas"]).toBe("{media} out of 5 · {n} responses");
    expect((fr as Record<string, string>)["{media} de 5 · 1 resposta"]).toBe("{media} sur 5 · 1 réponse");
    expect((uk as Record<string, string>)["{media} de 5 · 1 resposta"]).toBe("{media} з 5 · 1 відповідь");
  });
});
