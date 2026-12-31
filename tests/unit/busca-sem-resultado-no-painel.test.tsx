import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { UsoDasCapacidades } from "@/app/app/ai/agents/[id]/_components/UsoDasCapacidades";
import { apiClient } from "@/lib/api/client";

/**
 * O PAINEL DIZ "PROCUROU E NÃO ACHOU" — E NÃO CONFUNDE ISSO COM "NÃO USOU" (#484).
 *
 * A rota já devolvia `termos_sem_resultado` desde o caminho 2 (PR #2875), e a
 * tela o ignorava: `crm_search_products` aparecia como "3 usos, 3 falhas" e o
 * dono da loja não tinha como saber que os três eram o MESMO termo que não
 * existe no cadastro. O número era verdadeiro e inútil.
 *
 * O que este teste prende:
 *
 *  - busca que não achou → bloco com o termo, visível;
 *  - busca que achou / agente que não buscou → bloco AUSENTE, e os números do
 *    topo exatamente como estavam (o conserto não pode mexer na contagem).
 */
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn() },
}));

const CAPACIDADES = [
  {
    name: "crm_search_products",
    rotulo: "Buscar produto no catálogo",
    o_que_toca: "Catálogo",
    risco: "seguro",
    ligada: true,
    total: 3,
    falhas: 3,
    em_teste: 0,
    ultima_vez: "2026-12-01T10:00:00.000Z",
    sinal: "so_falha",
    recomendacao: "A única tentativa falhou.",
  },
];

function resposta(termos: unknown[]) {
  return {
    data: {
      janela_em_dias: 30,
      versao_lida: null,
      resumo: { usos: 3, falhas: 3, precisam_de_atencao: 1 },
      capacidades: CAPACIDADES,
      termos_sem_resultado: termos,
    },
  };
}

function renderizar(dados: unknown) {
  vi.mocked(apiClient.get).mockResolvedValue(dados as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <UsoDasCapacidades agentId="ag-1" active />
    </QueryClientProvider>,
  );
}

describe("o painel de capacidades mostra as buscas que não acharam nada (#484)", () => {
  it("termo procurado e não encontrado aparece com o número de buscas", async () => {
    renderizar(
      resposta([
        {
          tool_name: "crm_search_products",
          termo: "iphone 15 pro",
          total: 3,
          falhas: 3,
          taxa_de_falha: 1,
          ultima_vez: "2026-12-01T10:00:00.000Z",
        },
      ]),
    );

    const bloco = await screen.findByTestId("buscas-sem-resultado");
    expect(bloco.textContent).toContain("Buscas que não acharam nada");
    expect(bloco.textContent).toContain("iphone 15 pro");
    expect(bloco.textContent).toContain("3 de 3");
  });

  it("sem termo sem resultado, o bloco não aparece — quem não buscou não recebe aviso", async () => {
    renderizar(resposta([]));

    await screen.findByTestId("uso-total");
    expect(screen.queryByTestId("buscas-sem-resultado")).toBeNull();
  });

  it("os números do topo continuam os de hoje: o aviso não muda a contagem", async () => {
    renderizar(resposta([]));

    expect((await screen.findByTestId("uso-total")).textContent).toBe("3");
    expect(screen.getByTestId("uso-falhas").textContent).toBe("3");
  });
});
