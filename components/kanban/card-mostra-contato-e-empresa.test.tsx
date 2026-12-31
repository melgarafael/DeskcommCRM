import { DragDropContext, Droppable } from "@hello-pangea/dnd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildCardInput } from "@/lib/kanban/card-state";
import type { Lead } from "@/lib/types/leads";

import { KanbanCard } from "./KanbanCard";

/**
 * O card do funil diz QUEM é o cliente sob o título: o contato (toda instalação) e, com o módulo Empresas e
 * pessoas, a empresa. Sem repetir o que o título já diz — e SEM mexer na altura da faixa ① (h-5 + h-5 = h-10).
 *
 * Prova a ÁRVORE renderizada (o jsdom não mede pixel; a altura é a do e2e).
 */

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  usePermission: () => true,
  useUser: () => ({ id: "u-1" }),
  useActiveOrg: () => ({ orgId: "o-1", currency: "BRL" }),
}));
// Os diálogos do menu de ações não fazem parte desta medida: o que se olha aqui
// é o CORPO do card. Dublados, eles não arrastam a org, a moeda e as rotas de
// cada um para dentro do caso.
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

const AGORA = new Date("2026-10-27T12:00:00Z");

const LEAD = {
  id: "l-1",
  title: "CA2316 visita",
  value_cents: 250_000,
  currency: "BRL",
  tags: [],
  stage_changed_at: "2026-10-22T12:00:00Z",
  created_at: "2026-10-22T12:00:00Z",
  owner_kind: "user",
  owner_user_id: "u-1",
  owner_agent_id: null,
  owner_agent: null,
  next_action: null,
  score: null,
  contact_id: "c-1",
  tarefas: [],
} as unknown as Lead;

function montar(denso: boolean, extra: Partial<Lead> = {}) {
  const lead = { ...LEAD, ...extra } as Lead;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const card = buildCardInput(lead, {
    stageName: "Negociação",
    ownerNames: new Map([["u-1", "Marcos"]]),
    now: AGORA,
  });
  const r = render(
    <QueryClientProvider client={cliente}>
      <DragDropContext onDragEnd={() => undefined}>
        <Droppable droppableId="etapa-1" type="LEAD">
          {() => (
            <div>
              <KanbanCard card={card} lead={lead} index={0} pipelineId="p-1" etapas={[]} denso={denso} />
            </div>
          )}
        </Droppable>
      </DragDropContext>
    </QueryClientProvider>,
  );
  const grupo = r.container.querySelector('[role="group"]') as HTMLElement;
  const h3 = grupo.querySelector("h3") as HTMLElement;
  return { grupo, h3, container: r.container };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("card confortável — quem é o cliente", () => {
  it("⭐ sem identidade (título = contato): o DOM é o de sempre", () => {
    const { grupo, h3, container } = montar(false, { title: "Ana Souza", contact_label: "Ana Souza" });
    expect(container.querySelector('[data-testid="identidade-do-card"]')).toBeNull();
    expect(h3.className).toContain("line-clamp-2");
    expect(h3.className).toContain("h-10");
    expect(grupo).toHaveAttribute("aria-label", "Negócio: Ana Souza");
  });

  it("com o contato: linha com o nome, título em UMA linha (h-5) e o texto inteiro no `title`", () => {
    const { grupo, h3 } = montar(false, { contact_label: "Ana Souza" });
    const linha = screen.getByTestId("identidade-do-card");
    expect(linha).toHaveTextContent("Contato: Ana Souza");
    expect(linha.className).toContain("h-5");
    expect(h3.className).toContain("line-clamp-1");
    expect(h3.className).toContain("h-5");
    expect(h3).toHaveAttribute("title", "CA2316 visita");
    expect(grupo).toHaveAttribute("aria-label", "Negócio: CA2316 visita — Ana Souza");
  });

  it("⭐ com empresa e contato: os dois, a empresa primeiro", () => {
    montar(false, { contact_label: "Ana Souza", contact_company_name: "ACME" });
    const texto = screen.getByTestId("identidade-do-card").textContent ?? "";
    expect(texto.indexOf("ACME")).toBeGreaterThanOrEqual(0);
    expect(texto.indexOf("ACME")).toBeLessThan(texto.indexOf("Ana Souza"));
  });

  it("título = nome do contato e com empresa: a linha traz só a empresa", () => {
    montar(false, { title: "Ana Souza", contact_label: "Ana Souza", contact_company_name: "ACME" });
    const linha = screen.getByTestId("identidade-do-card");
    expect(linha).toHaveTextContent("Empresa: ACME");
    expect(linha).not.toHaveTextContent("Contato:");
  });
});

describe("card compacto — a identidade na MESMA linha do título", () => {
  it("⭐ nenhum <p> novo: um span cinza dentro do h3, e o `title` junta os dois", () => {
    const { grupo, h3 } = montar(true, { contact_label: "Ana Souza", contact_company_name: "ACME" });
    const span = screen.getByTestId("identidade-do-card");
    expect(span.tagName).toBe("SPAN");
    expect(h3).toContainElement(span);
    expect(grupo.querySelectorAll("p[data-testid='identidade-do-card']")).toHaveLength(0);
    expect(h3).toHaveAttribute("title", "CA2316 visita — ACME · Ana Souza");
  });

  it("sem identidade o `title` do compacto continua sendo só o título", () => {
    const { h3 } = montar(true);
    expect(h3).toHaveAttribute("title", "CA2316 visita");
  });
});
