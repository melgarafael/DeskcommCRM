/**
 * O CABEÇALHO DO FUNIL ENTRE 768 E 1023 px (#6562).
 *
 * ─── O defeito, como ele foi medido na main ────────────────────────────────
 *
 * A 768 px de janela com a barra lateral aberta (240 px) sobram 480 px de área
 * de conteúdo (x=264 a x=744). De `md:` para cima o cabeçalho era `flex-nowrap`
 * e o grupo de ações era `shrink-0`: o `h1` do funil encolhia até largura ZERO
 * (o nome sumia) e «Novo negócio» era empurrado para fora da tela (x=782–931 na
 * medição da issue). Em 700 px o desenho de celular do #6466 já resolvia; o
 * buraco era a faixa `md`–`lg`, onde a janela já não é de celular mas a lateral
 * ainda come 240 px.
 *
 * ─── O que este teste prova, e o que NÃO prova ─────────────────────────────
 *
 * O jsdom não tem motor de layout: medir largura aqui devolveria zero em tudo.
 * O que se prende é a ESTRUTURA que faz o conserto existir — o cabeçalho pode
 * quebrar em `md`, o grupo de ações pode encolher e quebrar por dentro, e o
 * título continua `min-w-0`/`truncate`. A medida em pixel do aceite (largura do
 * h1 maior que zero e borda direita do botão dentro de x=744) mora na sonda de
 * browser `tests/sonda-funil-768-6562.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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
vi.mock("@/hooks/kanban/useBoard", () => ({
  useBoard: () => ({
    data: {
      pipeline: {
        id: "p-1",
        name: "Vendas",
        vocabulary: null,
        settings: {},
        is_archived: false,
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
vi.mock("@/components/kanban/KanbanBoard", () => ({ KanbanBoard: () => null }));
vi.mock("@/components/kanban/BulkActionBar", () => ({ BulkActionBar: () => null }));
vi.mock("@/components/kanban/ListaDoFunil", () => ({ ListaDoFunil: () => null }));
vi.mock("@/components/kanban/CalendarioDoFunil", () => ({ CalendarioDoFunil: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { PipelinePageClient } from "./_client";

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
});

function montarPagina() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PipelinePageClient
        pipelineId="p-1"
        initialName="Vendas"
        role="admin"
        funis={[{ id: "p-1", name: "Vendas" }]}
        funilInicial={FUNIL_LEVE}
        etapasIniciais={ETAPAS}
      />
    </QueryClientProvider>,
  );
}

describe("cabeçalho do funil em 768 px com a lateral aberta (#6562)", () => {
  it("o título encolhe/trunca e o grupo de ações pode quebrar entre md e lg", () => {
    montarPagina();

    const cabecalho = screen.getByTestId("cabecalho-do-funil");
    expect(classes(cabecalho), "o cabeçalho continua sem poder quebrar em md").toContain(
      "md:flex-wrap",
    );
    expect(
      classes(cabecalho),
      "a partir de lg o cabeçalho precisa voltar ao nowrap do desktop",
    ).toContain("lg:flex-nowrap");
    // O celular não muda: abaixo de `md` continua uma linha só (#6466).
    expect(classes(cabecalho)).toContain("flex-nowrap");

    const titulo = screen.getByRole("heading", { level: 1 });
    expect(titulo).toHaveTextContent("Vendas");
    expect(classes(titulo), "o título do funil precisa encolher abaixo do conteúdo").toContain(
      "min-w-0",
    );
    expect(classes(titulo), "o título do funil precisa truncar com reticências").toContain(
      "truncate",
    );

    const acoes = screen.getByTestId("acoes-do-cabecalho");
    const classesDasAcoes = classes(acoes);
    expect(classesDasAcoes, "o grupo de ações continua sem poder quebrar por dentro").toContain(
      "flex-wrap",
    );
    expect(classesDasAcoes, "entre md e lg o grupo de ações precisa poder encolher").toContain(
      "max-lg:shrink",
    );
    expect(
      classesDasAcoes,
      "sem min-w-0 o item de flex não encolhe abaixo do conteúdo mínimo",
    ).toContain("max-lg:min-w-0");
    // Acima de lg o shrink-0 do desktop volta a valer.
    expect(classesDasAcoes).toContain("shrink-0");

    // O botão continua no cabeçalho (não some em md) e é um só.
    const novo = screen.getByRole("button", { name: /Novo negócio/ });
    expect(classes(novo)).not.toContain("md:hidden");
  });
});
