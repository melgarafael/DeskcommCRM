/**
 * O cartão "Contatos novos" (#5627): o total do período, uma linha por anúncio
 * de primeiro toque e a linha explícita de quem chegou sem anúncio. A soma das
 * linhas (anúncios + sem anúncio) tem de fechar com o total do rodapé — é a
 * mesma promessa que a conta pura prova em `lib/metrics/contatos-novos.test.ts`.
 */
import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { useContatosNovos } from "@/hooks/metrics/useContatosNovos";

import { ContatosNovosPanel } from "./ContatosNovosPanel";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/metrics/useContatosNovos", () => ({ useContatosNovos: vi.fn() }));

function resposta(parcial: Record<string, unknown> = {}) {
  return {
    data: {
      data: {
        window: { from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" },
        total: 4,
        com_anuncio: 3,
        sem_anuncio: 1,
        anuncios: [{ ad_id: "120210000000000001", titulo: "Promo de verão", total: 3 }],
        ...parcial,
      },
    },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  };
}

beforeEach(() => vi.clearAllMocks());

it("mostra o total, cada anúncio e a linha explícita `Sem anúncio`, fechando a soma", () => {
  vi.mocked(useContatosNovos).mockReturnValue(resposta() as never);

  render(
    <ContatosNovosPanel
      janela={{ from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" }}
    />,
  );

  expect(screen.getByText("Contatos novos · 4")).toBeTruthy();
  expect(screen.getByText("Promo de verão")).toBeTruthy();

  const semAnuncio = screen.getByText("Sem anúncio").closest("tr");
  expect(semAnuncio).toBeTruthy();
  expect(within(semAnuncio as HTMLElement).getByText("1")).toBeTruthy();

  const total = screen.getByText("Total").closest("tr");
  expect(total).toBeTruthy();
  const linhas = [3, 1];
  const soma = linhas.reduce((acc, n) => acc + n, 0);
  expect(within(total as HTMLElement).getByText(String(soma))).toBeTruthy();
});

it("mostra por anúncio e por campanha contatos, propostas, vendas, valor fechado e taxa, com anúncio sem venda em zero", () => {
  vi.mocked(useContatosNovos).mockReturnValue(
    resposta({
      conversao: {
        moeda: "BRL",
        total: {
          contatos: 4,
          propostas: 2,
          vendas: 1,
          valor_fechado_centavos: 5000,
          taxa_conversao: 0.25,
        },
        por_anuncio: [
          {
            ad_id: "120210000000000001",
            titulo: "Promo de verão",
            contatos: 2,
            propostas: 2,
            vendas: 1,
            valor_fechado_centavos: 5000,
            taxa_conversao: 0.5,
          },
          {
            ad_id: "120210000000000002",
            titulo: "Anúncio sem venda",
            contatos: 1,
            propostas: 0,
            vendas: 0,
            valor_fechado_centavos: 0,
            taxa_conversao: 0,
          },
        ],
        sem_anuncio: {
          ad_id: null,
          titulo: null,
          contatos: 1,
          propostas: 0,
          vendas: 0,
          valor_fechado_centavos: 0,
          taxa_conversao: 0,
        },
        por_campanha: [
          {
            campanha: "Campanha A",
            contatos: 2,
            propostas: 2,
            vendas: 1,
            valor_fechado_centavos: 5000,
            taxa_conversao: 0.5,
          },
        ],
        sem_campanha: {
          campanha: null,
          contatos: 2,
          propostas: 0,
          vendas: 0,
          valor_fechado_centavos: 0,
          taxa_conversao: 0,
        },
      },
    }) as never,
  );

  render(
    <ContatosNovosPanel
      janela={{ from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" }}
    />,
  );

  expect(screen.getByText("Conversão por anúncio e campanha")).toBeTruthy();

  const porAnuncio = screen.getByRole("region", { name: "Por anúncio" });
  const linhaPromo = within(porAnuncio).getByText("Promo de verão").closest("tr") as HTMLElement;
  const celulasPromo = within(linhaPromo).getAllByRole("cell");
  expect(celulasPromo[1]?.textContent).toBe("2");
  expect(celulasPromo[2]?.textContent).toBe("2");
  expect(celulasPromo[3]?.textContent).toBe("1");
  expect(celulasPromo[4]?.textContent).toMatch(/50,00/);
  expect(celulasPromo[5]?.textContent).toBe("50%");

  const linhaSemVenda = within(porAnuncio)
    .getByText("Anúncio sem venda")
    .closest("tr") as HTMLElement;
  const celulasSemVenda = within(linhaSemVenda).getAllByRole("cell");
  expect(celulasSemVenda[1]?.textContent).toBe("1");
  expect(celulasSemVenda[2]?.textContent).toBe("0");
  expect(celulasSemVenda[3]?.textContent).toBe("0");
  expect(celulasSemVenda[4]?.textContent).toMatch(/0,00/);
  expect(celulasSemVenda[5]?.textContent).toBe("0%");

  expect(within(porAnuncio).getByText("Sem anúncio")).toBeTruthy();

  const porCampanha = screen.getByRole("region", { name: "Por campanha" });
  const linhaCampanha = within(porCampanha)
    .getByText("Campanha A")
    .closest("tr") as HTMLElement;
  const celulasCampanha = within(linhaCampanha).getAllByRole("cell");
  expect(celulasCampanha[1]?.textContent).toBe("2");
  expect(celulasCampanha[2]?.textContent).toBe("2");
  expect(celulasCampanha[3]?.textContent).toBe("1");
  expect(celulasCampanha[4]?.textContent).toMatch(/50,00/);
  expect(celulasCampanha[5]?.textContent).toBe("50%");
  expect(within(porCampanha).getByText("Sem campanha")).toBeTruthy();
});

it("sem contato no período diz isso com todas as letras", () => {
  vi.mocked(useContatosNovos).mockReturnValue(
    resposta({ total: 0, com_anuncio: 0, sem_anuncio: 0, anuncios: [] }) as never,
  );

  render(<ContatosNovosPanel janela={null} />);

  expect(screen.getByText("Nenhum contato novo no período.")).toBeTruthy();
});
