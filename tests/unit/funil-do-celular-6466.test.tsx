/**
 * O FUNIL NO CELULAR PARA DE COMER A TELA (#6466).
 *
 * ─── O defeito, como ele foi medido na main ────────────────────────────────
 *
 * Em 390 px o cabeçalho empilhava o nome do funil e um grupo `flex-wrap` com
 * "Todos os funis", "Compacta", "Cor na coluna", as três abas e "Novo negócio"
 * (2–3 linhas); logo abaixo, a barra de filtros punha a busca em `w-full` e
 * mais quatro linhas de controles. O quadro começava na metade da tela.
 *
 * A decisão de produto está na issue e segue o molde do Inbox (#5465):
 *
 *   - os filtros moram numa gaveta aberta pelo botão «Filtros», com a contagem
 *     dos ativos; no computador a barra continua aberta como sempre;
 *   - "Compacta", "Cor na coluna" e "Todos os funis" vão para um menu «⋯» no
 *     celular; no computador os botões continuam visíveis;
 *   - as abas Quadro/Lista/Calendário ficam numa linha só, junto do nome;
 *   - "Novo negócio" vira botão flutuante (some quando há cards marcados, para
 *     não cobrir a barra de seleção em lote).
 *
 * ─── O que este teste prova, e o que NÃO prova ─────────────────────────────
 *
 * O jsdom não tem motor de layout: medir altura aqui devolveria zero em tudo.
 * O que se prende é a ESTRUTURA que produz a altura (as classes de media query
 * e a gaveta Radix), e a sabotagem que reprova é voltar a barra para sempre
 * visível ou devolver os botões ao cabeçalho do celular. A medida em pixel do
 * aceite ("dois terços da altura em 390 px") mora na sonda de browser
 * `tests/sonda-funil-6466-celular.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import type { Pipeline, Stage } from "@/lib/kanban/types";

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "u-1" }),
  useActiveOrg: () => ({ orgId: "org-1", role: "admin" }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({ useAssignableAgents: () => ({ data: [] }) }));
vi.mock("@/hooks/channels/useCoresDosCanais", () => ({
  CoresDosCanaisProvider: ({ children }: { children?: ReactNode }) => children,
  useCoresDosCanais: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/app/pipelines/p-1",
  useSearchParams: () => new URLSearchParams(),
}));
const arquivadoNoQuadro = vi.hoisted(() => ({ valor: false }));

vi.mock("@/hooks/kanban/useBoard", () => ({
  useBoard: () => ({
    data: {
      pipeline: {
        id: "p-1",
        name: "Vendas",
        vocabulary: null,
        settings: {},
        is_archived: arquivadoNoQuadro.valor,
      },
      stages: [],
      leads: [],
    },
    isLoading: false,
    error: null,
    pulses: new Map(),
    realtimeStatus: "SUBSCRIBED",
    seguranca: { divergencias: 0, ultimaVerificacao: null },
  }),
}));
vi.mock("@/hooks/kanban/useBulkAction", () => ({
  useBulkAction: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/kanban/NewLeadDialog", () => ({ NewLeadDialog: () => null }));
vi.mock("@/components/kanban/KanbanBoard", () => ({
  KanbanBoard: ({ onSelectionChange }: { onSelectionChange?: (ids: string[]) => void }) => (
    <button
      type="button"
      data-testid="simular-selecao"
      onClick={() => onSelectionChange?.(["l-1"])}
    >
      selecionar
    </button>
  ),
}));
vi.mock("@/components/kanban/BulkActionBar", () => ({ BulkActionBar: () => null }));
vi.mock("@/components/kanban/ListaDoFunil", () => ({ ListaDoFunil: () => null }));
vi.mock("@/components/kanban/CalendarioDoFunil", () => ({ CalendarioDoFunil: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { FilterBar } from "@/components/kanban/FilterBar";
import { PipelinePageClient } from "@/app/app/pipelines/[id]/_client";

const classes = (el: Element) => el.className.split(/\s+/).filter(Boolean);

const FUNIL_LEVE = {
  id: "p-1",
  name: "Vendas",
  vocabulary: null,
  settings: {},
  is_archived: false,
} as unknown as Pipeline;
const ETAPAS = [
  { id: "e-1", name: "Prospecção", position: 0, is_won: false, is_lost: false },
] as unknown as Stage[];

afterEach(cleanup);
beforeEach(() => {
  window.localStorage.clear();
  arquivadoNoQuadro.valor = false;
});

function comQuery(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function montarPagina(funis = [{ id: "p-1", name: "Vendas" }]) {
  return comQuery(
    <PipelinePageClient
      pipelineId="p-1"
      initialName="Vendas"
      role="admin"
      funis={funis}
      funilInicial={FUNIL_LEVE}
      etapasIniciais={ETAPAS}
    />,
  );
}

describe("filtros numa gaveta no celular (#6466)", () => {
  it("a barra vira gaveta: o gatilho «Filtros» tem a contagem dos ativos", async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <FilterBar
        filters={{ search: "ana", owner: "u-1", status: "open", overdueOnly: true }}
        onChange={() => {}}
        leads={[]}
      />,
    );

    // A barra aberta de sempre continua no DOM — escondida só abaixo de `md`.
    const barra = screen.getByTestId("barra-de-filtros");
    expect(
      classes(barra),
      "a barra de filtros voltou a ficar sempre visível no celular",
    ).toContain("max-md:hidden");

    const gatilho = screen.getByTestId("abrir-filtros");
    expect(classes(gatilho), "o gatilho «Filtros» precisa ser só do celular").toContain(
      "md:hidden",
    );
    expect(gatilho.textContent).toContain("Filtros");
    // busca + responsável + status + atrasados = 4
    expect(gatilho.textContent, "o botão não mostra quantos filtros estão ativos").toContain("4");
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("gaveta-de-filtros")).toBeNull();

    await user.click(gatilho);
    const gaveta = screen.getByRole("dialog", { name: "Filtros" });
    expect(gaveta).toBe(screen.getByTestId("gaveta-de-filtros"));
    expect(classes(gaveta)).toContain("md:hidden");
    // Os MESMOS controles, agora dentro da gaveta — busca inclusive.
    expect(within(gaveta).getByPlaceholderText("Buscar por título…")).toBeInTheDocument();
    expect(within(gaveta).getByRole("button", { name: /^Responsável:/ })).toBeInTheDocument();
    expect(within(gaveta).getByRole("button", { name: /^Status:/ })).toBeInTheDocument();
    expect(within(gaveta).getByRole("button", { name: "Limpar filtros" })).toBeInTheDocument();
  });

  it("sem filtro ativo o botão «Filtros» não inventa contagem", () => {
    render(<FilterBar filters={{ status: "all" }} onChange={() => {}} leads={[]} />);
    const gatilho = screen.getByTestId("abrir-filtros");
    expect(gatilho.textContent).toContain("Filtros");
    expect(gatilho.textContent?.replace(/\s/g, "")).toBe("Filtros");
  });

  it("Esc fecha a gaveta e devolve o foco ao botão «Filtros»", async () => {
    const user = userEvent.setup({ delay: null });
    render(<FilterBar filters={{ status: "all" }} onChange={() => {}} leads={[]} />);
    const gatilho = screen.getByTestId("abrir-filtros");
    await user.click(gatilho);
    expect(screen.getByTestId("gaveta-de-filtros")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("gaveta-de-filtros")).toBeNull();
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("cabeçalho do funil numa linha no celular (#6466)", () => {
  it("no celular: abas junto do nome, menu «⋯» e «Novo negócio» flutuante", async () => {
    const user = userEvent.setup({ delay: null });
    montarPagina();

    const cabecalho = screen.getByTestId("cabecalho-do-funil");
    expect(classes(cabecalho), "o cabeçalho voltou a empilhar em duas linhas").toContain(
      "flex-nowrap",
    );

    // O grupo que no computador é a barra de ações dissolve no cabeçalho do
    // celular (`display: contents`), senão as abas caem para outra linha.
    const acoes = screen.getByTestId("acoes-do-cabecalho");
    expect(classes(acoes), "o grupo de ações deixou de dividir a linha do título").toContain(
      "max-md:contents",
    );

    // No celular o menu «⋯» é a única porta para as ações secundárias; no
    // computador ele some e os botões de sempre ficam.
    const menu = screen.getByTestId("menu-do-funil");
    expect(classes(menu), "o menu «⋯» precisa ser só do celular").toContain("md:hidden");
    expect(menu).toHaveAccessibleName("Mais ações");
    for (const id of ["ir-para-todos-os-funis", "densidade-do-quadro", "cor-da-etapa-no-quadro"]) {
      expect(
        classes(screen.getByTestId(id)),
        `${id} ficou visível no celular em vez de morar no menu «⋯»`,
      ).toContain("max-md:hidden");
    }

    // As abas continuam na linha do nome: não somem abaixo de `md` e não
    // encolhem até sumir.
    const abas = screen.getByTestId("abas-da-visao");
    expect(classes(abas)).not.toContain("max-md:hidden");
    expect(classes(abas)).toContain("max-md:shrink-0");

    // O único botão "Novo negócio" (os testes irmãos dependem de ser um só)
    // sai do fluxo no celular e vira o botão flutuante, sem mexer no desktop.
    const novo = screen.getByRole("button", { name: /Novo negócio/ });
    expect(classes(novo)).toContain("max-md:fixed");
    expect(classes(novo)).toContain("max-md:rounded-full");
    expect(classes(novo)).not.toContain("md:hidden");

    await user.click(menu);
    const todos = screen.getByTestId("menu-todos-os-funis");
    expect(todos).toHaveTextContent("Todos os funis");
    expect(todos.getAttribute("href")).toBe("/app/kanban?lista=1");
    expect(screen.getByRole("menuitemcheckbox", { name: "Compacta" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemcheckbox", { name: "Cor na coluna" })).toBeInTheDocument();

    await user.click(screen.getByRole("menuitemcheckbox", { name: "Compacta" }));
    expect(window.localStorage.getItem("quadro:densidade")).toBe("compacta");
  });

  it("funil arquivado: sem abas nem flutuante, mas o menu «⋯» guarda as preferências de leitura", async () => {
    const user = userEvent.setup({ delay: null });
    arquivadoNoQuadro.valor = true;
    comQuery(
      <PipelinePageClient
        pipelineId="p-1"
        initialName="Vendas"
        role="admin"
        funis={[{ id: "p-1", name: "Vendas" }]}
        funilInicial={{ ...FUNIL_LEVE, is_archived: true } as unknown as Pipeline}
        etapasIniciais={ETAPAS}
      />,
    );
    expect(screen.queryByTestId("abas-da-visao")).toBeNull();
    expect(screen.queryByRole("button", { name: /Novo negócio/ })).toBeNull();
    // Na main «Compacta» e «Cor na coluna» aparecem no quadro arquivado; no
    // celular os botões ficam `max-md:hidden`, então o menu é a única porta.
    const menu = screen.getByTestId("menu-do-funil");
    await user.click(menu);
    expect(screen.getByRole("menuitemcheckbox", { name: "Compacta" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemcheckbox", { name: "Cor na coluna" })).toBeInTheDocument();
    expect(screen.queryByTestId("menu-todos-os-funis")).toBeNull();
  });

  it("com cards marcados, o flutuante some no celular para não cobrir a barra de seleção", async () => {
    const user = userEvent.setup({ delay: null });
    montarPagina();
    const novo = screen.getByTestId("novo-negocio");
    expect(classes(novo)).not.toContain("max-md:hidden");
    await user.click(screen.getByTestId("simular-selecao"));
    expect(classes(novo), "o botão flutuante cobriria a BulkActionBar no rodapé").toContain(
      "max-md:hidden",
    );
    // No computador o botão "Novo negócio" do cabeçalho não some com seleção.
    expect(classes(novo)).not.toContain("md:hidden");
  });
});
