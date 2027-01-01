import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ListaDoFunil } from "./ListaDoFunil";
import type { LeadFilters } from "@/lib/kanban/filters";
import type { Pipeline, Stage } from "@/lib/kanban/types";

/**
 * A ABA LISTA LEVA A ESCOLHA DA BARRA PARA A CONSULTA (#3172, fatia 2; #6412, item 3).
 *
 * O que se mede aqui é o lado da TELA: o que a Lista pede ao hook (e, por ele,
 * à rota) para cada escolha da barra, que filtro novo volta para a página 1, e
 * que todos os filtros vão para a consulta sem faixa de aviso. O lado da rota está
 * em `app/api/v1/pipelines/[id]/leads/filtros.test.ts`.
 */
const { useLeadsPaginados } = vi.hoisted(() => ({ useLeadsPaginados: vi.fn() }));

vi.mock("@/hooks/kanban/useLeadsPaginados", () => ({
  LEADS_POR_PAGINA: 50,
  useLeadsPaginados: (...args: unknown[]) => useLeadsPaginados(...args),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
// A ficha é a mesma do quadro: abri-la aqui mediria a ficha, não a aba.
vi.mock("./LeadDossier", () => ({ LeadDossier: () => null }));

const ANA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FUNIL = { id: "p-1", name: "Vendas", vocabulary: null, settings: {} } as unknown as Pipeline;
const ETAPAS = [
  { id: "e-1", name: "Prospecção", position: 0, is_won: false, is_lost: false },
] as unknown as Stage[];

const PAGINA = {
  leads: [{ id: "l-1", title: "Negócio A", stage_id: "e-1", value_cents: null, currency: null }],
  page: 1,
  perPage: 50,
  hasMore: true,
};

function montar(filtros: LeadFilters) {
  return render(<ListaDoFunil pipelineId="p-1" pipeline={FUNIL} stages={ETAPAS} filtros={filtros} />);
}

beforeEach(() => {
  useLeadsPaginados.mockReset();
  useLeadsPaginados.mockReturnValue({ data: PAGINA, isLoading: false, error: null });
});

describe("a Lista e a barra de filtros", () => {
  it("⭐ Responsável e Status da barra vão para o pedido da página", () => {
    montar({ owner: ANA, status: "open" });

    expect(useLeadsPaginados).toHaveBeenLastCalledWith("p-1", 1, { owner: ANA, status: "open" }, 50);
  });

  it("\"Todos\" da barra (`any`/`all`) não vira filtro: o funil inteiro", () => {
    montar({ owner: "any", status: "all" });

    expect(useLeadsPaginados).toHaveBeenLastCalledWith("p-1", 1, {}, 50);
  });

  it("filtro NOVO volta para a página 1 — a página 2 de antes não é a 2 de agora", async () => {
    const { rerender } = montar({});
    await userEvent.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(useLeadsPaginados).toHaveBeenLastCalledWith("p-1", 2, {}, 50);

    rerender(
      <ListaDoFunil pipelineId="p-1" pipeline={FUNIL} stages={ETAPAS} filtros={{ owner: ANA }} />,
    );

    expect(useLeadsPaginados).toHaveBeenLastCalledWith("p-1", 1, { owner: ANA }, 50);
  });

  it("busca, etiqueta, atrasados, motivo e categoria vão para o pedido sem faixa de aviso", () => {
    montar({
      owner: ANA,
      status: "lost",
      search: "TD-001",
      tag: ["vip", "solar"],
      tagMode: "ou",
      overdueOnly: true,
      lostReason: "Preço",
      lostCategory: "Risco",
    });

    expect(useLeadsPaginados).toHaveBeenLastCalledWith(
      "p-1",
      1,
      expect.objectContaining({
        owner: ANA,
        status: "lost",
        search: "TD-001",
        tag: ["vip", "solar"],
        tagMode: "ou",
        overdueOnly: true,
        hoje: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        lostReason: "Preço",
        lostCategory: "Risco",
      }),
      50,
    );
    expect(screen.queryByTestId("lista-filtros-fora")).toBeNull();
  });

  it("só com o que a Lista aplica, nenhum aviso", () => {
    montar({ owner: ANA, status: "won" });

    expect(screen.queryByTestId("lista-filtros-fora")).toBeNull();
  });

  it("vazio com filtro diz \"com este filtro\", e não que o funil está vazio", () => {
    useLeadsPaginados.mockReturnValue({
      data: { leads: [], page: 1, perPage: 50, hasMore: false },
      isLoading: false,
      error: null,
    });
    montar({ owner: ANA });

    expect(screen.getByText("Nenhum negócio com este filtro.")).toBeTruthy();
  });

  it("busca nova na página 2 volta para a página 1 e vazio com busca diz \"com este filtro\"", async () => {
    const { rerender } = montar({});
    await userEvent.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(useLeadsPaginados).toHaveBeenLastCalledWith("p-1", 2, {}, 50);

    useLeadsPaginados.mockReturnValue({
      data: { leads: [], page: 1, perPage: 50, hasMore: false },
      isLoading: false,
      error: null,
    });
    rerender(
      <ListaDoFunil pipelineId="p-1" pipeline={FUNIL} stages={ETAPAS} filtros={{ search: "solar" }} />,
    );

    expect(useLeadsPaginados).toHaveBeenLastCalledWith("p-1", 1, { search: "solar" }, 50);
    expect(screen.getByText("Nenhum negócio com este filtro.")).toBeTruthy();
  });

  it("o negócio do link (`?lead=`) vai para o pedido e não conta como filtro da barra", () => {
    useLeadsPaginados.mockReturnValue({
      data: { leads: [], page: 1, perPage: 50, hasMore: false },
      isLoading: false,
      error: null,
    });
    render(
      <ListaDoFunil pipelineId="p-1" pipeline={FUNIL} stages={ETAPAS} filtros={{}} leadPedido={ANA} />,
    );

    expect(useLeadsPaginados).toHaveBeenLastCalledWith("p-1", 1, { lead: ANA }, 50);
    expect(screen.getByText("Nenhum negócio nesta página.")).toBeTruthy();
  });
});
