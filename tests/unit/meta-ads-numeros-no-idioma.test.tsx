/**
 * OS NÚMEROS DA TABELA DE CAMPANHAS SEGUEM O IDIOMA DO PAINEL (#7313).
 *
 * Impressões e porcentagens saíam sempre no formato brasileiro. O dinheiro é
 * outra pergunta (#7417): sai no formato da moeda da conta, em qualquer idioma.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TabelaDeCampanhas } from "@/app/app/ads/meta/_components/TabelaDeCampanhas";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { LinhaDeCampanha } from "@/lib/plataformas-de-anuncio/types";

afterEach(cleanup);

const LINHA: LinhaDeCampanha = {
  campanhaId: "c1",
  nome: "Campanha de teste",
  status: "ACTIVE",
  veiculacao: "ACTIVE",
  objetivo: "OUTCOME_LEADS",
  criadaEm: "2026-08-14T09:31:10+0000",
  iniciadaEm: "2026-08-14T09:31:10+0000",
  resultado: { valor: null, custoPorResultado: null, indicador: null },
  gasto: 4321.5,
  impressoes: 12345,
  alcance: 80,
  cpm: 5,
  ctr: 1.25,
  connectRate: null,
  frequencia: 1.2,
  cpc: 0.5,
  hookRate: null,
  thruPlays: null,
};

/** O texto de cada célula da campanha, com o espaço da moeda normalizado. */
async function celulas(locale: string, moeda: string): Promise<string[]> {
  render(
    <IdiomaProvider locale={locale}>
      <TabelaDeCampanhas linhas={[LINHA]} moeda={moeda} />
    </IdiomaProvider>,
  );
  const linha = (await screen.findByText("Campanha de teste")).closest("tr")!;
  return within(linha)
    .getAllByRole("cell")
    .map((c) => (c.textContent ?? "").replace(/\s/g, " ").trim());
}

describe("os números da tabela de campanhas seguem o idioma do painel", () => {
  it("em inglês, usa o formato inglês e escreve o dinheiro no formato da moeda", async () => {
    const textos = await celulas("en", "BRL");

    expect(textos).toEqual(expect.arrayContaining(["12,345", "R$ 4.321,50", "1.25%", "1.20"]));
    expect(textos).toContain("—");
  });

  it("em português, escreve o dinheiro no formato da moeda da conta", async () => {
    const textos = await celulas("pt-BR", "USD");

    expect(textos).toEqual(expect.arrayContaining(["12.345", "$4,321.50", "1,25%", "1,20"]));
    expect(textos).toContain("—");
  });

  it("em espanhol, peso mexicano não sai no jeito da Espanha", async () => {
    const textos = await celulas("es", "MXN");

    expect(textos).toEqual(expect.arrayContaining(["12.345", "$4,321.50", "1,25%", "1,20"]));
    expect(textos.join(" ")).not.toContain("MXN");
  });

  it("guarani, sem centavos, não sai cem vezes maior", async () => {
    const textos = await celulas("pt-BR", "PYG");

    expect(textos).toEqual(expect.arrayContaining(["Gs. 4.322", "Gs. 5"]));
    expect(textos.join(" ")).not.toContain("432.150");
  });
});
