import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resumirResultadosPorEtapa } from "@/lib/kanban/resumo-da-busca";
import type { Pipeline, Stage } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
vi.mock("@/hooks/leads/useAtRiskLeads", () => ({
  useCoolingLeadIds: () => ({ data: [] }),
}));
vi.mock("@/hooks/leads/useReactivations", () => ({
  useReactivations: () => ({ data: [] }),
}));
vi.mock("@/hooks/kanban/useBoard", () => ({
  chaveDoQuadro: (id: string | null) => ["board", id],
  useBoard: () => ({ data: undefined, isLoading: false, isError: false, error: null, pulses: new Map() }),
}));
vi.mock("@/hooks/kanban/useMoveCard", () => ({
  useMoveCard: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/kanban/useRenameStage", () => ({
  useRenameStage: () => ({ mutate: vi.fn() }),
}));
vi.mock("./LeadDossier", () => ({ LeadDossier: () => null }));
vi.mock("./CamposObrigatoriosDialog", () => ({ CamposObrigatoriosDialog: () => null }));
vi.mock("./LoseLeadDialog", () => ({ LoseLeadDialog: () => null }));
vi.mock("./RetomarComoNovoNegocioDialog", () => ({ RetomarComoNovoNegocioDialog: () => null }));
vi.mock("./CardsDaColuna", () => ({
  CardsDaColuna: ({ leads }: { leads: Lead[] }) => (
    <div data-testid="cards-da-coluna">{leads.map((l) => l.title).join(",")}</div>
  ),
}));

import { KanbanBoard } from "./KanbanBoard";

const PIPELINE = {
  id: "p-1",
  name: "Vendas",
  vocabulary: null,
  settings: {},
} as unknown as Pipeline;

const ETAPAS: Stage[] = [
  { id: "e-1", name: "Entrada", position: 1000, is_won: false, is_lost: false, is_archived: false, color: "#2563eb" },
  { id: "e-2", name: "Proposta", position: 2000, is_won: false, is_lost: false, is_archived: false, color: "#f59e0b" },
  { id: "e-3", name: "Fechou", position: 3000, is_won: true, is_lost: false, is_archived: false, color: "#16a34a" },
] as unknown as Stage[];

const lead = (id: string, stageId: string, title: string): Lead =>
  ({
    id,
    stage_id: stageId,
    title,
    status: "open",
    position_in_stage: 1000,
    tags: [],
    value_cents: null,
    currency: null,
  }) as unknown as Lead;

function montar(leads: Lead[], buscaAtiva: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <KanbanBoard
        pipelineId="p-1"
        pipeline={PIPELINE}
        stages={ETAPAS}
        leads={leads}
        buscaAtiva={buscaAtiva}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("resumirResultadosPorEtapa", () => {
  it("soma o total e devolve apenas etapas com resultado, na ordem das etapas", () => {
    const mapa = new Map<string, Lead[]>([
      ["e-1", []],
      ["e-2", [lead("l1", "e-2", "A"), lead("l2", "e-2", "B")]],
      ["e-3", [lead("l3", "e-3", "C")]],
    ]);

    const resumo = resumirResultadosPorEtapa(ETAPAS, mapa);

    expect(resumo.total).toBe(3);
    expect(resumo.etapas.map((e) => [e.stage.id, e.quantidade])).toEqual([
      ["e-2", 2],
      ["e-3", 1],
    ]);
  });
});

describe("contador de resultados da busca no topo do Quadro (#6412, item 2)", () => {
  it("sem busca ativa, não exibe o contador", () => {
    montar([lead("l1", "e-3", "Venda")], false);

    expect(screen.queryByTestId("resumo-busca-quadro")).toBeNull();
  });

  it("com busca ativa e 1 resultado na última etapa, usa singular e mantém todas as colunas visíveis", () => {
    montar([lead("l1", "e-3", "FR M/17")], true);

    const barra = screen.getByTestId("resumo-busca-quadro");
    expect(barra.textContent).toContain("1 resultado em:");
    expect(screen.getByTestId("resultado-busca-etapa-e-3").textContent).toContain("Fechou");
    expect(screen.getByTestId("resultado-busca-etapa-e-3").textContent).toContain("1");
    expect(screen.queryByTestId("resultado-busca-etapa-e-1")).toBeNull();
    expect(screen.queryByTestId("resultado-busca-etapa-e-2")).toBeNull();

    const colunas = document.querySelectorAll("[data-etapa-do-quadro]");
    expect(colunas).toHaveLength(3);
  });

  it("com busca ativa e vários resultados, mostra total e etapas clicáveis que rolam o quadro até a coluna", async () => {
    const user = userEvent.setup();
    montar(
      [
        lead("l1", "e-2", "Solar 1"),
        lead("l2", "e-2", "Solar 2"),
        lead("l3", "e-3", "Solar 3"),
      ],
      true,
    );

    const barra = screen.getByTestId("resumo-busca-quadro");
    expect(barra.textContent).toContain("3 resultados em:");
    expect(barra.className).toContain("max-md:overflow-x-auto");
    expect(barra.className).toContain("md:flex-wrap");

    const quadro = document.querySelector<HTMLElement>("[data-quadro-do-funil]")!;
    const colunaFechou = document.querySelector<HTMLElement>('[data-etapa-do-quadro="e-3"]')!;
    const scrollTo = vi.fn();
    quadro.scrollTo = scrollTo;
    Object.defineProperty(quadro, "clientWidth", { value: 400, configurable: true });
    quadro.scrollLeft = 0;
    quadro.getBoundingClientRect = () =>
      ({ left: 0, width: 400, top: 0, right: 400, bottom: 600, height: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    colunaFechou.getBoundingClientRect = () =>
      ({ left: 900, width: 320, top: 0, right: 1220, bottom: 600, height: 600, x: 900, y: 0, toJSON: () => ({}) }) as DOMRect;

    await user.click(screen.getByTestId("resultado-busca-etapa-e-3"));

    expect(scrollTo).toHaveBeenCalledWith({
      left: 860,
      top: 0,
      behavior: "smooth",
    });
  });

  it("com busca ativa sem nenhum resultado, avisa claramente e mantém as colunas", () => {
    montar([], true);

    const barra = screen.getByTestId("resumo-busca-quadro");
    expect(barra.textContent).toContain("Nenhum resultado para esta busca.");
    expect(document.querySelectorAll("[data-etapa-do-quadro]")).toHaveLength(3);
  });
});
