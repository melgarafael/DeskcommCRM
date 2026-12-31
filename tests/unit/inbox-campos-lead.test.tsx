import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

function renderPainel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (current: typeof conversation) => (
    <QueryClientProvider client={client}>
      <CRMSidePanel conversation={current} />
    </QueryClientProvider>
  );
  const utils = render(view(conversation));
  return { ...utils, refresh: () => utils.rerender(view({ ...conversation, service_revision: 2 })) };
}

const CONTACT = "c0000000-0000-4000-8000-000000000001";

const conversation = {
  id: "cv-1",
  organization_id: "org-1",
  contact_id: CONTACT,
  tags: [],
  contacts: { id: CONTACT, display_name: "Fulana", name: null, phone_number: "5511999", tags: [] },
} as unknown as NonNullable<React.ComponentProps<typeof CRMSidePanel>["conversation"]>;

const LEAD = {
  id: "l-1",
  title: "Negócio existente",
  status: "open",
  value_cents: 10_000,
  currency: "BRL",
  updated_at: "2026-08-01T00:00:00Z",
  pipeline_id: "p-1",
  description: null,
  tags: [],
  expected_close_date: null,
  custom_fields: { empresa: "ACME" },
  field_defs: [{ key: "empresa", label: "Empresa", type: "text" as const }],
};

const RESPOSTA = {
  leads: [LEAD],
  orders: [],
  activities: [],
  demandas: [],
};

const get = vi.fn();
const patch = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => get(...args),
    post: vi.fn(),
    patch: (...args: unknown[]) => patch(...args),
  },
}));
/**
 * Com `data: null` o `NewLeadDialog` nunca entra na árvore (o painel só o monta
 * sob `contactId && defaultPipeline.data`), e o caso do rótulo só via a string.
 * Com o funil padrão de verdade o clique abre o diálogo, e o teste passa a
 * guardar a IDENTIDADE do botão — trocar o rótulo com o do editor de tags
 * deixa de ser invisível.
 */
const ETAPA = {
  id: "s-1", organization_id: "org-1", pipeline_id: "p-1", name: "Novo", slug: "novo",
  position: 1000, color: null, is_won: false, is_lost: false, is_archived: false,
  expected_duration_hours: null,
};
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({
    data: {
      pipeline: {
        id: "p-1", organization_id: "org-1", name: "Funil", slug: "funil", description: null,
        is_default: true, is_archived: false, position: 1000, vocabulary: {}, settings: {},
      },
      stages: [ETAPA],
    },
    isError: false,
    isLoading: false,
  }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutate: vi.fn(), isPending: false }),
}));

beforeEach(() => {
  get.mockReset();
  patch.mockReset();
  patch.mockResolvedValue({ data: { ...LEAD } });
});

describe("painel do inbox — campos do lead", () => {
  it("mostra SÓ os campos do funil — título e valor não entram nesta barra", async () => {
    get.mockResolvedValue({ data: RESPOSTA });
    renderPainel();

    const secao = await screen.findByTestId("inbox-campos-lead");
    expect(secao.querySelector("#title")).toBeNull();
    expect(secao.querySelector("#valueReais")).toBeNull();

    const empresa = await screen.findByLabelText("Empresa");
    expect((empresa as HTMLInputElement).value).toBe("ACME");
  });

  it("funil sem campos extras diz isso — não inventa o formulário padrão", async () => {
    get.mockResolvedValue({
      data: { ...RESPOSTA, leads: [{ ...LEAD, field_defs: [] }] },
    });
    renderPainel();

    const secao = await screen.findByTestId("inbox-campos-lead");
    await waitFor(() => expect(secao.textContent).toMatch(/não tem campos extras/i));
    expect(screen.queryByLabelText("Empresa")).toBeNull();
  });

  it("gravar manda o campo customizado no PATCH do lead", async () => {
    get.mockResolvedValue({ data: RESPOSTA });
    renderPainel();

    const empresa = await screen.findByLabelText("Empresa");
    await userEvent.clear(empresa);
    await userEvent.type(empresa, "Nova Co");
    const chamadasAntes = get.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    await waitFor(() => expect(patch).toHaveBeenCalled());
    const [rota, corpo] = patch.mock.calls[0] as [string, Record<string, unknown>];
    expect(rota).toBe("/api/v1/leads/l-1");
    expect(corpo.custom_fields).toEqual({ empresa: "Nova Co" });
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(chamadasAntes));
  });

  it("refreshes untouched custom fields while retaining the operator's draft", async () => {
    const lead = {
      ...LEAD,
      custom_fields: { empresa: "ACME", prazo: "15 days" },
      field_defs: [...LEAD.field_defs, { key: "prazo", label: "Prazo", type: "text" as const }],
    };
    get.mockResolvedValue({ data: { ...RESPOSTA, leads: [lead] } });
    const { refresh } = renderPainel();

    const empresa = await screen.findByLabelText("Empresa");
    await userEvent.clear(empresa);
    await userEvent.type(empresa, "Local draft");

    get.mockResolvedValue({
      data: { ...RESPOSTA, leads: [{ ...lead, custom_fields: { empresa: "ACME", prazo: "30 days" } }] },
    });
    refresh();

    await waitFor(() => expect(screen.getByLabelText("Prazo")).toHaveValue("30 days"));
    expect(empresa).toHaveValue("Local draft");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/leads/l-1", {
      custom_fields: { empresa: "Local draft" },
    }));
  });

  it("keeps newer edits and refreshed values after a pending save completes", async () => {
    const lead = {
      ...LEAD,
      custom_fields: { empresa: "ACME", prazo: "15 days" },
      field_defs: [...LEAD.field_defs, { key: "prazo", label: "Prazo", type: "text" as const }],
    };
    get.mockResolvedValue({ data: { ...RESPOSTA, leads: [lead] } });
    let completeSave!: (response: { data: typeof lead }) => void;
    patch.mockImplementationOnce(() => new Promise((resolve) => { completeSave = resolve; }));
    const { refresh } = renderPainel();

    const empresa = await screen.findByLabelText("Empresa");
    await userEvent.clear(empresa);
    await userEvent.type(empresa, "First edit");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await userEvent.clear(empresa);
    await userEvent.type(empresa, "Second edit");

    get.mockResolvedValue({
      data: { ...RESPOSTA, leads: [{ ...lead, custom_fields: { empresa: "ACME", prazo: "30 days" } }] },
    });
    refresh();
    await waitFor(() => expect(screen.getByLabelText("Prazo")).toHaveValue("30 days"));

    const saved = { ...lead, custom_fields: { empresa: "First edit", prazo: "30 days" } };
    get.mockResolvedValue({ data: { ...RESPOSTA, leads: [saved] } });
    completeSave({ data: saved });
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled());
    expect(empresa).toHaveValue("Second edit");
    expect(screen.getByLabelText("Prazo")).toHaveValue("30 days");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(patch).toHaveBeenNthCalledWith(2, "/api/v1/leads/l-1", {
      custom_fields: { empresa: "Second edit" },
    }));
  });

  it("dois negócios: trocar o selecionado troca o formulário", async () => {
    get.mockResolvedValue({
      data: {
        ...RESPOSTA,
        leads: [
          LEAD,
          {
            ...LEAD,
            id: "l-2",
            title: "Outro negócio",
            custom_fields: {},
            field_defs: LEAD.field_defs,
          },
        ],
      },
    });
    renderPainel();

    await screen.findByTestId("inbox-lead-l-1");
    expect((screen.getByLabelText("Empresa") as HTMLInputElement).value).toBe("ACME");
    await userEvent.click(screen.getByTestId("inbox-lead-l-2"));
    expect((screen.getByLabelText("Empresa") as HTMLInputElement).value).toBe("");
  });

  it("leitura que FALHA não vira 'Sem negócios.'", async () => {
    get.mockRejectedValue(new Error("500"));
    renderPainel();

    const secao = await screen.findByTestId("inbox-campos-lead");
    await waitFor(() => expect(secao.textContent).toMatch(/não consegui ler/i));
    expect(secao.textContent).not.toMatch(/sem negócios/i);
  });
});

describe("painel do inbox — o botão diz o que faz (issue #908)", () => {
  // "Lead" era lido como "ver o lead deste contato", mas abre o diálogo que
  // CRIA um novo; o card existente se edita em "Negócios recentes", logo abaixo.
  it("o botão que cria se chama 'Novo negócio' — e abre o diálogo de criação", async () => {
    get.mockResolvedValue({ data: RESPOSTA });
    renderPainel();

    const botao = await screen.findByRole("button", { name: "Novo negócio" });
    expect(screen.queryByRole("button", { name: "Lead" })).toBeNull();

    // O rótulo sozinho não diz de QUEM ele é: sem o clique, trocá-lo com o do
    // editor de tags mantinha o caso verde.
    await userEvent.click(botao);
    expect(await screen.findByRole("dialog", { name: "Novo negócio" })).toBeTruthy();
  });
});

// A seção de tarefas do painel (#4630) aparece em toda conversa com contato e tem
// testes próprios (tarefa-da-demanda-no-inbox, tarefas-da-demanda-no-painel).
vi.mock("@/components/inbox/TarefasDaDemanda", () => ({ TarefasDaDemanda: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  useAuth: () => ({ user: { support: null } }),
  useActiveOrg: () => ({ currency: "BRL", country: null }),
}));
