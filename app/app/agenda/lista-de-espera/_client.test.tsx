/**
 * A rota de tipos devolve também os DESATIVADOS, porque a tela de cadastro precisa deles
 * para reativar. A inscrição na lista de espera os recusa com 404: o campo só pode
 * oferecer os ativos, sem filtrar o cache que outras telas compartilham.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: getMock, post: vi.fn(), patch: vi.fn() },
}));

import { ListaDeEspera } from "./_client";

const ATIVO = { id: "11111111-1111-4111-8111-111111111111", name: "Avaliação", is_active: true };
const DESATIVADO = { id: "22222222-2222-4222-8222-222222222222", name: "Clareamento antigo", is_active: false };

function montar(tipos: unknown[]) {
  getMock.mockImplementation(async (url: string) =>
    url === "/api/v1/agenda/tipos"
      ? { data: tipos }
      : {
          data: {
            config: { ativa: true, prazo_maximo_minutos: 60, margem_antes_minutos: 30, prazo_minimo_minutos: 10 },
            fila: [],
          },
        },
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ListaDeEspera podeConfigurar={false} podeOperar />
    </QueryClientProvider>,
  );
  return qc;
}

beforeEach(() => vi.clearAllMocks());

describe("lista de espera · o campo Atendimento", () => {
  it("oferece só os tipos ativos, e o cache compartilhado guarda todos", async () => {
    const qc = montar([ATIVO, DESATIVADO]);
    const campo = await screen.findByLabelText("Atendimento");
    await within(campo).findByRole("option", { name: "Avaliação" });

    expect(within(campo).queryByRole("option", { name: "Clareamento antigo" })).toBeNull();
    expect(qc.getQueryData(["agenda", "tipos"])).toEqual([ATIVO, DESATIVADO]);
  });

  it("sem nenhum tipo ativo, avisa onde resolver em vez de mostrar um campo vazio", async () => {
    montar([DESATIVADO]);
    await waitFor(() => expect(screen.getByText(/Nenhum atendimento ativo/)).toBeInTheDocument());
    expect(screen.queryByRole("option", { name: "Escolha o atendimento" })).toBeNull();
    expect(screen.getByRole("button", { name: "Inscrever" })).toBeDisabled();
  });
});
