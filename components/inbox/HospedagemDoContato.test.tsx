/**
 * O bloco "Hospedagem" da lateral da conversa (T7 da hotelaria): a estadia do
 * contato, lida da API de reservas — e nada, nem um `fetch`, para a empresa que
 * não usa a hotelaria.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useCapacidadesLigadas: vi.fn() }));

import { apiClient } from "@/lib/api/client";
import { useCapacidadesLigadas } from "@/hooks/auth/AuthProvider";
import { ApiError } from "@/lib/api/types";

import { HospedagemDoContato } from "./HospedagemDoContato";

const get = vi.mocked(apiClient.get);
const capacidades = vi.mocked(useCapacidadesLigadas);
const CONTATO = "66666666-6666-4666-8666-666666666666";

function reserva(campos: Record<string, unknown>) {
  return {
    id: "r-1",
    propriedade_id: "p-1",
    propriedade_nome: "Hotel Mar",
    external_id: "PMS-1",
    contact_id: CONTATO,
    status: "hospedada",
    chegada: "2026-12-20",
    saida: "2026-12-23",
    quarto: "214",
    ...campos,
  };
}

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <HospedagemDoContato contactId={CONTATO} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  get.mockReset();
  capacidades.mockReturnValue(["hotelaria"]);
});
afterEach(cleanup);

describe("HospedagemDoContato", () => {
  it("sem a capacidade `hotelaria`, nada renderiza e nenhum fetch sai", () => {
    capacidades.mockReturnValue([]);
    const { container } = montar();
    expect(container.innerHTML).toBe("");
    expect(get).not.toHaveBeenCalled();
  });

  it("com reserva hospedada: hotel, quarto, datas e o link para o painel", async () => {
    get.mockResolvedValue({ data: [reserva({})] });
    montar();

    expect(
      await screen.findByText("Hospedado em Hotel Mar · quarto 214 · 20/12 a 23/12"),
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: "Ver no painel" });
    expect(link.getAttribute("href")).toBe("/app/hotelaria");
    expect(get).toHaveBeenCalledWith(
      `/api/v1/hotelaria/reservas?contato_id=${CONTATO}&ordem=-chegada&limit=10`,
    );
  });

  it("cada status tem a sua frase, e sem quarto a frase não tem o pedaço do quarto", async () => {
    get.mockResolvedValue({
      data: [
        reserva({
          id: "r-2",
          status: "confirmada",
          quarto: null,
          chegada: "2027-01-05",
          saida: "2027-01-07",
        }),
        reserva({
          id: "r-3",
          status: "cancelada",
          quarto: null,
          chegada: "2026-11-01",
          saida: "2026-11-03",
        }),
      ],
    });
    montar();

    expect(await screen.findByText("Reserva confirmada em Hotel Mar · 05/01 a 07/01")).toBeTruthy();
    expect(screen.getByText("Reserva cancelada em Hotel Mar · 01/11 a 03/11")).toBeTruthy();
  });

  it("sem reservas: diz que não há reserva", async () => {
    get.mockResolvedValue({ data: [] });
    montar();
    expect(await screen.findByText("Nenhuma reserva deste contato.")).toBeTruthy();
  });

  it('leitura que falha não vira "nenhuma reserva"', async () => {
    get.mockRejectedValue(new ApiError(500, "internal_error", undefined, "req-1"));
    montar();
    expect(await screen.findByText("Não consegui ler as reservas.")).toBeTruthy();
    expect(screen.queryByText("Nenhuma reserva deste contato.")).toBeNull();
  });

  it("404 (hotelaria desligada depois que a tela carregou) esconde o bloco", async () => {
    get.mockRejectedValue(new ApiError(404, "not_found", undefined, "req-2"));
    const { container } = montar();
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(container.querySelector("[data-testid='hospedagem-do-contato']")).toBeNull(),
    );
    expect(screen.queryByText("Não consegui ler as reservas.")).toBeNull();
  });
});
