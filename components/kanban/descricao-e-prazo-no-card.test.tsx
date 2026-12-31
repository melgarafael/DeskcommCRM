/**
 * #5825 — O ASSUNTO E O PRAZO NA FACE DO CARD, sem abrir o dossiê.
 *
 * ─── Por que este arquivo existe ────────────────────────────────────────────
 *
 * A descrição e o fechamento previsto existiam só em "Dados do negócio", com o
 * card aberto. A montagem aqui é a de produção (`buildCardInput` → `KanbanCard`)
 * e a medida é a árvore renderizada: provar o objeto não provaria que a face do
 * card o desenha.
 *
 * Cada caso prende UM dos três itens do pedido, mais o caso de controle que o
 * pedido exige: negócio sem descrição e sem data continua idêntico ao de antes.
 *
 * O que NÃO se mede aqui: altura em pixel (jsdom não faz layout) — o truncamento
 * é medido pela CLASSE (`line-clamp-*`) e pelo texto inteiro no `title`.
 */
import { DragDropContext, Droppable } from "@hello-pangea/dnd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildCardInput } from "@/lib/kanban/card-state";
import type { Lead } from "@/lib/types/leads";

import { KanbanCard } from "./KanbanCard";

/** O idioma da tela troca por caso: a MESMA montagem sai em pt-BR e em es. */
const idioma = vi.hoisted(() => ({ atual: "pt-BR" as "pt-BR" | "es" }));

vi.mock("@/hooks/i18n/useT", async () => {
  const { traduzir } = await import("@/lib/i18n/dicionario");
  return { useT: () => (chave: string) => traduzir(chave, idioma.atual) };
});
vi.mock("@/hooks/i18n/useLocaleDeData", async () => {
  const { tagDeIdioma, localeDeData } = await import("@/lib/i18n/datas");
  return {
    useTagDeIdioma: () => tagDeIdioma(idioma.atual),
    useLocaleDeData: () => localeDeData(idioma.atual),
  };
});
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  usePermission: () => true,
  useUser: () => ({ id: "u-1" }),
  useActiveOrg: () => ({ orgId: "o-1", currency: "BRL" }),
}));
vi.mock("./EditLeadDialog", () => ({ EditLeadDialog: () => null }));
vi.mock("./LoseLeadDialog", () => ({ LoseLeadDialog: () => null }));
vi.mock("./MoveToOtherPipelineDialog", () => ({ MoveToOtherPipelineDialog: () => null }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useWinLead: () => ({ mutate: vi.fn(), isPending: false }),
  useEditLead: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({
  useAssignableAgents: () => ({ data: [] }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { post: vi.fn(), get: vi.fn(), patch: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...resto }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...resto}>
      {children}
    </a>
  ),
}));

const AGORA = new Date("2026-11-07T12:00:00Z");
/** 5 dias parado na etapa → o rodapé escreve "5d". */
const ENTRADA_NA_ETAPA = "2026-11-02T12:00:00Z";

const DESCRICAO = "descrição teste";
const FECHAMENTO = "2026-12-08";

const LEAD: Lead = {
  id: "l-1",
  title: "ACME — renovação anual",
  description: DESCRICAO,
  expected_close_date: FECHAMENTO,
  value_cents: 100,
  recurring_value_cents: null,
  recurring_period: null,
  currency: "BRL",
  tags: [],
  stage_changed_at: ENTRADA_NA_ETAPA,
  created_at: ENTRADA_NA_ETAPA,
  stage_id: "e-1",
  owner_kind: "user",
  owner_user_id: "u-1",
  owner_agent_id: null,
  owner_agent: null,
  next_action: null,
  score: null,
  contact_id: null,
  tarefas: [],
} as unknown as Lead;

function montar(lead: Lead = LEAD, opcoes: { denso?: boolean } = {}) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const card = buildCardInput(lead, {
    stageName: "Negociação",
    ownerNames: new Map([["u-1", "Marcos"]]),
    coolingIds: new Set<string>(),
    reactivations: new Map(),
    canonicalTags: [],
    now: AGORA,
  });
  const { container } = render(
    <QueryClientProvider client={cliente}>
      <DragDropContext onDragEnd={() => undefined}>
        <Droppable droppableId="etapa-1" type="LEAD">
          {() => (
            <div>
              <KanbanCard
                card={card}
                lead={lead}
                index={0}
                pipelineId="p-1"
                etapas={[]}
                denso={opcoes.denso}
              />
            </div>
          )}
        </Droppable>
      </DragDropContext>
    </QueryClientProvider>,
  );
  return container.querySelector("[data-densidade]") as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  idioma.atual = "pt-BR";
  vi.useFakeTimers({ now: AGORA.getTime(), shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#5825 · o card do funil mostra descrição e fechamento previsto", () => {
  it("⭐ DESCRIÇÃO — aparece na face do card, junto do valor", () => {
    const cartao = montar();

    const descricao = within(cartao).getByTestId("card-descricao");
    expect(descricao).toHaveTextContent(DESCRICAO);
    // Perto do VALOR, como o pedido diz: o valor vem antes, na mesma faixa.
    const valor = within(cartao).getByTestId("card-valor");
    expect(
      valor.compareDocumentPosition(descricao) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("descrição LONGA é cortada em duas linhas, com o texto inteiro no title", () => {
    const longa = "Cliente pediu desconto na implantação e quer o contrato em 12 meses, ".repeat(3);
    const cartao = montar({ ...LEAD, description: longa } as Lead);

    const descricao = within(cartao).getByTestId("card-descricao");
    expect(descricao.className).toContain("line-clamp-2");
    expect(descricao).toHaveAttribute("title", longa);
  });

  it("⭐ FECHAMENTO PREVISTO — na linha de baixo, entre o responsável e o tempo", () => {
    const cartao = montar();
    const rodape = within(cartao).getByTestId("rodape-do-card");

    const data = within(rodape).getByTestId("card-fechamento");
    // dd/mm/aaaa — a MESMA régua da data da Lista, no idioma de quem lê.
    expect(data).toHaveTextContent("08/12/2026");
    expect(within(rodape).getByText(/Marcos/)).toBeInTheDocument();
    // Entre os dois: depois do dono e antes do tempo na etapa.
    const dono = within(rodape).getByText(/Marcos/);
    expect(dono.compareDocumentPosition(data) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const tempo = within(rodape).getByText("5d");
    expect(data.compareDocumentPosition(tempo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("o rótulo do prazo nomeia o dado (não é uma data solta)", () => {
    const cartao = montar();
    const data = within(cartao).getByTestId("card-fechamento");

    expect(data.getAttribute("title") ?? data.getAttribute("aria-label")).toContain(
      "Fechamento previsto",
    );
  });

  it("⭐ SEM descrição e SEM data: o card é o de hoje, sem linha nova nenhuma", () => {
    const cartao = montar({ ...LEAD, description: null, expected_close_date: null } as Lead);

    expect(within(cartao).queryByTestId("card-descricao")).toBeNull();
    expect(within(cartao).queryByTestId("card-fechamento")).toBeNull();
    // O resto da face continua igual.
    expect(within(cartao).getByTestId("card-valor")).toHaveTextContent("1");
    const rodape = within(cartao).getByTestId("rodape-do-card");
    expect(within(rodape).getByText(/Marcos/)).toBeInTheDocument();
    expect(within(rodape).getByText("5d")).toBeInTheDocument();
  });

  it("descrição em branco (só espaços) não vira linha vazia", () => {
    const cartao = montar({ ...LEAD, description: "   " } as Lead);

    expect(within(cartao).queryByTestId("card-descricao")).toBeNull();
  });

  it("data ilegível não é inventada: nada é renderizado", () => {
    const cartao = montar({ ...LEAD, expected_close_date: "sem-data" } as Lead);

    expect(within(cartao).queryByTestId("card-fechamento")).toBeNull();
  });

  it("no compacto a descrição cabe em UMA linha, ainda com o texto inteiro no title", () => {
    const longa = "Cliente pediu desconto na implantação e quer o contrato em 12 meses";
    const cartao = montar({ ...LEAD, description: longa } as Lead, { denso: true });

    const descricao = within(cartao).getByTestId("card-descricao");
    expect(descricao.className).toContain("line-clamp-1");
    expect(descricao).toHaveAttribute("title", longa);
  });

  it("card que muda de etapa continua mostrando a descrição e a etapa NOVA", () => {
    const card = buildCardInput({ ...LEAD, stage_id: "e-2" } as Lead, {
      stageName: "Fechamento",
      ownerNames: new Map([["u-1", "Marcos"]]),
      coolingIds: new Set<string>(),
      reactivations: new Map(),
      canonicalTags: [],
      now: AGORA,
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={cliente}>
        <DragDropContext onDragEnd={() => undefined}>
          <Droppable droppableId="etapa-2" type="LEAD">
            {() => (
              <div>
                <KanbanCard
                  card={card}
                  lead={LEAD}
                  index={0}
                  pipelineId="p-1"
                  etapas={[]}
                  naColuna={false}
                />
              </div>
            )}
          </Droppable>
        </DragDropContext>
      </QueryClientProvider>,
    );
    const cartao = container.querySelector("[data-densidade]") as HTMLElement;

    expect(within(cartao).getByTestId("card-descricao")).toHaveTextContent(DESCRICAO);
    expect(within(cartao).getByTestId("etapa-fora-da-coluna")).toHaveTextContent("Fechamento");
  });

  it("em espanhol o rótulo do prazo é traduzido", () => {
    idioma.atual = "es";
    const cartao = montar();
    const data = within(cartao).getByTestId("card-fechamento");

    expect(data.getAttribute("title") ?? data.getAttribute("aria-label")).toContain(
      "Cierre previsto",
    );
  });
});
