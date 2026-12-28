/**
 * O FORMULÁRIO DE CONTATO SEGUE O PERFIL DO PAÍS (issue #5285).
 *
 * Com um perfil fora de Brasil e Portugal (o genérico `XX`), a tela de Novo
 * contato não mostra CPF, CEP nem UF, aceita o documento como texto livre e
 * cria o contato só com nome e e-mail (ou nome e telefone). Com o Brasil, o
 * formulário de sempre continua intacto. A ficha de edição segue a mesma régua.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render as renderRTL, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EditContactDialog } from "@/components/contacts/EditContactDialog";
import { NewContactDialog } from "@/components/contacts/NewContactDialog";
import type { Contact } from "@/lib/types/contacts";

const orgAtiva = vi.hoisted(() => ({
  atual: {
    currency: "BRL",
    country: null as string | null,
    orgId: "org-1",
    role: "admin",
  },
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => orgAtiva.atual,
  useAuth: () => ({ activeOrg: null }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/tags/useDefinirCorDaEtiqueta", () => ({
  useDefinirCorDaEtiqueta: () => ({ definirCor: vi.fn(async () => true) }),
}));

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));

const update = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  isPending: false,
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({ useUpdateContact: () => update }));

function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderRTL(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const CONTATO = {
  id: "ct-1",
  organization_id: "org-1",
  name: "Ana",
  display_name: "Ana",
  email: null,
  phone_number: null,
  cpf_available: false,
  birthdate: null,
  tags: [],
  custom_fields: {},
  zip_code: null,
  street: null,
  number: null,
  complement: null,
  district: null,
  city: null,
  state: null,
} as unknown as Contact;

beforeEach(() => {
  vi.clearAllMocks();
  orgAtiva.atual = { currency: "BRL", country: null, orgId: "org-1", role: "admin" };
  api.get.mockImplementation(async (url: unknown) => {
    if (String(url).includes("/api/v1/pipelines/default")) {
      return {
        data: {
          pipeline: { id: "p-1", name: "Funil", settings: {} },
          stages: [],
        },
      };
    }
    return { data: [] };
  });
  api.post.mockResolvedValue({
    data: {
      contact: {
        id: "ct-novo",
        name: "Ana",
        email: "ana@example.test",
        phone_number: null,
      },
      action: "created",
      conversa: { aberta: false, motivo: "sem_telefone" },
    },
  });
  api.patch.mockResolvedValue({ data: { contact: CONTATO } });
  update.mutateAsync = vi.fn(async () => ({}));
  update.isPending = false;
});

afterEach(cleanup);

describe("Novo contato — país fora de Brasil e Portugal", () => {
  it("não mostra CPF, CEP nem UF e cria com nome e e-mail", async () => {
    orgAtiva.atual = { ...orgAtiva.atual, country: "XX" };
    const usuario = userEvent.setup();
    render(<NewContactDialog open onOpenChange={() => {}} />);

    expect(screen.queryByLabelText(/CPF/i)).toBeNull();
    expect(screen.queryByLabelText("CEP")).toBeNull();
    expect(screen.queryByLabelText("UF")).toBeNull();
    expect(screen.getByLabelText(/Documento/i)).toBeTruthy();

    await usuario.type(screen.getByLabelText("Nome"), "Ana");
    await usuario.type(screen.getByLabelText("Email"), "ana@example.test");
    await usuario.click(screen.getByRole("button", { name: "Criar contato" }));

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    const corpo = api.post.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(corpo).toMatchObject({
      name: "Ana",
      email: "ana@example.test",
      source: "manual",
    });
    expect(corpo).not.toHaveProperty("cpf");
    expect(corpo).not.toHaveProperty("zip_code");
    expect(corpo).not.toHaveProperty("state");
  });

  it("aceita também só nome e telefone em E.164", async () => {
    orgAtiva.atual = { ...orgAtiva.atual, country: "XX" };
    const usuario = userEvent.setup();
    render(<NewContactDialog open onOpenChange={() => {}} />);

    await usuario.type(screen.getByLabelText("Nome"), "Ana");
    await usuario.type(screen.getByLabelText(/Telefone/i), "+244923456789");
    await usuario.click(screen.getByRole("button", { name: "Criar contato" }));

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    const corpo = api.post.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(corpo).toMatchObject({
      name: "Ana",
      phone_number: "+244923456789",
      source: "manual",
    });
  });
});

describe("Novo contato — Brasil continua igual", () => {
  it("mostra CPF, CEP e UF como sempre", () => {
    orgAtiva.atual = { ...orgAtiva.atual, country: null };
    render(<NewContactDialog open onOpenChange={() => {}} />);

    expect(screen.getByLabelText(/CPF/i)).toBeTruthy();
    expect(screen.getByLabelText("CEP")).toBeTruthy();
    expect(screen.getByLabelText("UF")).toBeTruthy();
    expect(screen.queryByLabelText(/Documento/i)).toBeNull();
  });
});

describe("Editar contato — país fora de Brasil e Portugal", () => {
  it("esconde CPF, CEP e UF e aceita documento em texto livre", async () => {
    orgAtiva.atual = { ...orgAtiva.atual, country: "XX" };
    const usuario = userEvent.setup();
    render(<EditContactDialog contact={CONTATO} open onOpenChange={() => {}} />);

    expect(screen.queryByLabelText(/CPF/i)).toBeNull();
    expect(screen.queryByLabelText("CEP")).toBeNull();
    expect(screen.queryByLabelText("UF")).toBeNull();
    const documento = screen.getByLabelText("Documento");
    expect(documento).toBeTruthy();

    await usuario.type(documento, "BI 003862011LA042");
    await usuario.click(screen.getByRole("button", { name: "Salvar" }));

    await waitFor(() => expect(update.mutateAsync).toHaveBeenCalledTimes(1));
    const corpo = update.mutateAsync.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(corpo.cpf).toBe("BI 003862011LA042");
    expect(corpo).not.toHaveProperty("zip_code");
    expect(corpo).not.toHaveProperty("state");
  });

  it("no Brasil a ficha mantém CPF, CEP e UF", () => {
    orgAtiva.atual = { ...orgAtiva.atual, country: "BR" };
    render(<EditContactDialog contact={CONTATO} open onOpenChange={() => {}} />);

    expect(screen.getByLabelText("CPF")).toBeTruthy();
    expect(screen.getByLabelText("CEP")).toBeTruthy();
    expect(screen.getByLabelText("UF")).toBeTruthy();
  });
});
