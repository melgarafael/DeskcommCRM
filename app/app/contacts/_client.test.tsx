/**
 * As caixas de seleção da lista de Contatos seguem o MESMO portão da barra de
 * lote (#2484, F3). Medido na prova pela tela do #2913: o viewer via 25 caixas
 * de linha e o "selecionar todas", marcava, e nenhuma barra aparecia — um
 * controle que não leva a nada.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ContactsListClient } from "@/app/app/contacts/_client";
import type { ContactListFilters } from "@/hooks/contacts/useContactList";
import type { Contact } from "@/lib/types/contacts";

let podeEditar = true;
let clientePelaAgenda = false;
let papelAtivo: "viewer" | "agent" = "viewer";
let duasPaginas = false;
let ultimoResponsavel: string | undefined;

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", role: papelAtivo, cliente_pela_agenda: clientePelaAgenda }),
  usePermission: () => podeEditar,
  useUser: () => ({ id: "eu-1" }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({
    data: [
      { user_id: "eu-1", role: "admin", full_name: "Eu Mesmo" },
      { user_id: "socio-2", role: "agent", full_name: "Bruno Lima" },
    ],
  }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/channels/SeletorDeCanalParaConversa", () => ({
  useConversaNovaComEscolhaDeCanal: () => ({
    iniciarConversa: vi.fn(),
    abrindo: false,
    seletor: null,
  }),
}));
vi.mock("@/components/contacts/EditContactDialog", () => ({ EditContactDialog: () => null }));
vi.mock("@/components/contacts/NewContactDialog", () => ({ NewContactDialog: () => null }));
vi.mock("@/components/contacts/ImportContactsDialog", () => ({ ImportContactsDialog: () => null }));
vi.mock("@/components/contacts/MergeDialog", () => ({ MergeDialog: () => null }));

const CONTATO = {
  id: "c-1",
  organization_id: "org-1",
  name: "Joana Prado",
  display_name: null,
  email: null,
  email_normalized: null,
  phone_number: null,
  cpf_available: false,
  birthdate: null,
  is_blocked: false,
  is_personal: false,
  blocked_reason: null,
  is_anonymized: false,
  anonymized_at: null,
  is_merged_into: null,
  merged_at: null,
  consent: {},
  tags: [],
  source: "manual",
  source_metadata: {},
  custom_fields: {},
  created_at: "2026-01-01T10:00:00.000Z",
  updated_at: "2026-01-01T10:00:00.000Z",
  last_activity_at: null,
  first_service_at: null,
  ai_opt_out: false,
} satisfies Contact;

vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: ({ tag, tagMode, source, responsavel }: ContactListFilters) => {
    ultimoResponsavel = responsavel;
    const selected = typeof tag === "string" ? [tag] : (tag ?? []);
    const contacts = [
      { ...CONTATO, tags: ["blue"] },
      { ...CONTATO, id: "c-2", name: "Rui Lima", source: "whatsapp", tags: ["green"] },
    ].filter((contact) =>
      (!source || contact.source === source) &&
      (tagMode === "ou"
        ? selected.some((name) => contact.tags.includes(name))
        : selected.every((name) => contact.tags.includes(name))),
    );
    return {
      isLoading: false,
      isError: false,
      data: {
        pages: [
          { data: contacts },
          ...(duasPaginas
            ? [{ data: [{ ...CONTATO, id: "c-3", name: "Ana Silva", tags: [] as string[] }] }]
            : []),
        ],
      },
      hasNextPage: false,
    };
  },
}));

function renderLista() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ContactsListClient />
    </QueryClientProvider>,
  );
}

const caixas = () => screen.queryAllByRole("checkbox", { name: /^Selecionar/ });

beforeEach(() => {
  podeEditar = true;
  clientePelaAgenda = false;
  duasPaginas = false;
});

describe("caixas de seleção da lista de contatos", () => {
  it("quem pode editar vê uma caixa por linha mais o 'selecionar todas'", () => {
    renderLista();
    // Controle positivo: a consulta acha as caixas quando elas existem, então
    // o zero do caso de baixo é ausência, e não sonda cega.
    expect(caixas()).toHaveLength(3);
  });

  it("sem contact.update (viewer), nenhuma caixa — nem de linha, nem 'todas'", () => {
    podeEditar = false;
    renderLista();
    expect(screen.getByText("Joana Prado")).toBeInTheDocument();
    expect(caixas()).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Selecionar todos os contatos visíveis" }),
    ).toBeNull();
    // O filtro por responsável segue a régua da carteira: Atendente para cima.
    expect(screen.queryByTestId("filtro-responsavel")).toBeNull();
  });

  // Abaixo de `md` o cabeçalho da tabela some (lista em cartão), e com ele a
  // caixa "selecionar todas": o botão é a porta que a substitui.
  it("o botão 'Selecionar todos' do celular marca todas as linhas", async () => {
    const user = userEvent.setup();
    renderLista();
    await user.click(screen.getByRole("button", { name: "Selecionar todos os contatos visíveis" }));
    expect(caixas()).toHaveLength(3);
    for (const caixa of caixas()) expect(caixa).toHaveAttribute("aria-checked", "true");
  });
  it("mantém os contatos selecionados ao navegar e seleciona só os visíveis", async () => {
    duasPaginas = true;
    const user = userEvent.setup();
    renderLista();
    await user.click(screen.getByRole("button", { name: "Selecionar todos os contatos visíveis" }));
    expect(screen.getByText("2 contatos selecionados")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.queryByText("Joana Prado")).toBeNull();
    expect(screen.getByText("Ana Silva")).toBeInTheDocument();
    expect(screen.getByText("2 contatos selecionados")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Selecionar todos os contatos visíveis" }));
    expect(screen.getByText("3 contatos selecionados")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Página anterior" }));
    expect(screen.getByText("Joana Prado")).toBeInTheDocument();
    expect(screen.getByText("3 contatos selecionados")).toBeInTheDocument();
  });
});

it("can combine mutually exclusive contact tags and switch from AND to OR", async () => {
  const user = userEvent.setup();
  renderLista();
  await user.click(screen.getByRole("button", { name: "Tag: todas" }));
  expect(screen.getByRole("menuitemcheckbox", { name: "green" })).toBeInTheDocument();
  await user.click(screen.getByRole("menuitemcheckbox", { name: "blue" }));
  expect(screen.queryByText("Rui Lima")).toBeNull();
  await user.click(screen.getByRole("menuitemcheckbox", { name: "green" }));
  expect(screen.queryByText("Joana Prado")).toBeNull();
  await user.click(screen.getByRole("menuitemradio", { name: "Qualquer uma (OU)" }));
  expect(screen.getByText("Joana Prado")).toBeInTheDocument();
  expect(screen.getByText("Rui Lima")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Limpar filtros" }));
  await user.click(screen.getByRole("button", { name: "Todas as origens" }));
  await user.click(screen.getByRole("menuitem", { name: "Manual" }));
  await user.click(screen.getByRole("button", { name: "Tag: todas" }));
  expect(screen.queryByRole("menuitemcheckbox", { name: "green" })).toBeNull();
});

it("keeps the automatic customer suggestion tied to its setting while editing tags", async () => {
  const user = userEvent.setup();
  clientePelaAgenda = true;
  renderLista();
  await user.click(screen.getByRole("button", { name: "Tag: todas" }));
  expect(screen.getByRole("menuitemcheckbox", { name: "cliente" })).toBeInTheDocument();
  await user.click(screen.getByRole("menuitemcheckbox", { name: "blue" }));
  clientePelaAgenda = false;
  await user.click(screen.getByRole("menuitemcheckbox", { name: "green" }));
  expect(screen.queryByRole("menuitemcheckbox", { name: "cliente" })).toBeNull();
});

it("filtra por responsável: eu, um colega, sem responsável e de volta a todos", async () => {
  const user = userEvent.setup();
  renderLista();
  const abrir = () => user.click(screen.getByTestId("filtro-responsavel"));
  const escolher = async (nome: string | RegExp) => {
    await abrir();
    await user.click(screen.getByRole("menuitemradio", { name: nome }));
  };
  expect(ultimoResponsavel).toBeUndefined();
  await escolher("Meus");
  expect(ultimoResponsavel).toBe("eu-1");
  await escolher(/Bruno Lima/);
  expect(ultimoResponsavel).toBe("socio-2");
  await escolher("Sem responsável");
  expect(ultimoResponsavel).toBe("ninguem");
  await escolher("Todos");
  expect(ultimoResponsavel).toBeUndefined();
  await abrir();
  // Eu entro só como "Meus", não repetido pelo nome.
  expect(screen.queryByRole("menuitemradio", { name: /Eu Mesmo/ })).toBeNull();
});

describe("botões de escrita seguem o papel (issue #7532)", () => {
  it("viewer não vê Importar CSV, Sincronizar agenda, Importar etiquetas nem Novo contato", () => {
    papelAtivo = "viewer";
    renderLista();
    expect(screen.getByText("Joana Prado")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Importar CSV" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sincronizar agenda" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Importar etiquetas do WhatsApp" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Novo contato" })).toBeNull();
  });

  it("agent vê os botões de escrita", () => {
    papelAtivo = "agent";
    renderLista();
    expect(screen.getByRole("button", { name: "Importar CSV" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sincronizar agenda" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Importar etiquetas do WhatsApp" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Novo contato" })).toBeInTheDocument();
  });
});
