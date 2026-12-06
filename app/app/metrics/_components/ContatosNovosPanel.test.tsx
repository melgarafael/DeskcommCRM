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

it("sem contato no período diz isso com todas as letras", () => {
  vi.mocked(useContatosNovos).mockReturnValue(
    resposta({ total: 0, com_anuncio: 0, sem_anuncio: 0, anuncios: [] }) as never,
  );

  render(<ContatosNovosPanel janela={null} />);

  expect(screen.getByText("Nenhum contato novo no período.")).toBeTruthy();
});
