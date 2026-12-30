/**
 * A FICHA DO CONTATO ESCONDE O BOTÃO "EDITAR" DE QUEM SÓ VISUALIZA (#7424).
 *
 * `PATCH /api/v1/contacts/[id]` exige papel `agent` ou acima (`resolveAuthDual`
 * com `role: "agent"`). Mostrar o botão "Editar" para `viewer` oferecia uma
 * porta que o servidor recusa com 403 ao salvar.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContactDetailClient } from "@/app/app/contacts/[id]/_client";
import type { Role } from "@/lib/auth/types";
import type { Contact } from "@/lib/types/contacts";

const papel = vi.hoisted(() => ({ atual: "agent" as Role }));
const sessao = vi.hoisted(() => ({ support: null as null | { access_mode: string } }));
const dialogoEdicao = vi.hoisted(() => ({ montado: false, aberto: false }));

vi.mock("@/components/pagamentos/CobrancasDoCliente", () => ({ CobrancasDoCliente: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({
    orgId: "org-1",
    name: "Loja",
    role: papel.atual,
    cliente_pela_agenda: false,
  }),
  useAuth: () => ({
    user: { id: "u-1", is_platform_admin: false, support: sessao.support },
    activeOrg: {
      orgId: "org-1",
      name: "Loja",
      role: papel.atual,
      cliente_pela_agenda: false,
    },
  }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/hooks/contacts/useContact", () => ({
  useContact: () => ({
    isLoading: false,
    isError: false,
    data: { data: contato },
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/leads/useTiposDeLink", () => ({
  useTiposDeLink: () => [],
}));
vi.mock("@/components/contacts/TimelineView", () => ({ TimelineView: () => null }));
vi.mock("@/components/contacts/EditContactDialog", () => ({
  EditContactDialog: ({ open }: { open: boolean }) => {
    dialogoEdicao.montado = true;
    dialogoEdicao.aberto = open;
    return open ? <div role="dialog" aria-label="Editar contato" /> : null;
  },
}));
vi.mock("@/components/contacts/AnonymizeDialog", () => ({ AnonymizeDialog: () => null }));
vi.mock("@/components/contacts/PropostasDeDado", () => ({ PropostasDeDado: () => null }));
vi.mock("@/components/kanban/ConversaNoDossie", () => ({ ConversaNoDossie: () => null }));
vi.mock("@/components/voice/DialButton", () => ({ DialButton: () => null }));
vi.mock("@/components/contacts/TelefonesDaFicha", () => ({ TelefonesDaFicha: () => null }));
vi.mock("@/components/contacts/CartaoDaCarteira", () => ({ CartaoDaCarteira: () => null }));
vi.mock("@/components/contacts/RoteirosDoContato", () => ({ RoteirosDoContato: () => null }));
vi.mock("@/components/contacts/UltimasCompras", () => ({ UltimasComprasDoContato: () => null }));

const BASE = {
  id: "c-1",
  organization_id: "org-1",
  name: "Joana Prado",
  display_name: "Joana",
  email: null,
  email_normalized: null,
  phone_number: "+5511999998888",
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
  source: "whatsapp",
  source_metadata: {},
  custom_fields: {},
  created_at: "2026-01-01T10:00:00.000Z",
  updated_at: "2026-01-01T10:00:00.000Z",
  last_activity_at: null,
  first_service_at: null,
  ai_opt_out: false,
} satisfies Contact;

let contato: Contact = BASE;

function abrirFicha(extra: Partial<Contact> = {}) {
  contato = { ...BASE, ...extra };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const comQuery = (ui: ReactNode) => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
  render(comQuery(<ContactDetailClient contactId="c-1" />));
  // Controle de vacuidade: a ficha montou antes de afirmar ausências.
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Joana");
}

beforeEach(() => {
  papel.atual = "agent";
  sessao.support = null;
  dialogoEdicao.montado = false;
  dialogoEdicao.aberto = false;
});

afterEach(() => cleanup());

describe("ficha do contato — botão Editar por papel (#7424)", () => {
  it("viewer não vê o botão Editar nem monta o diálogo de edição", () => {
    papel.atual = "viewer";
    abrirFicha();

    expect(screen.queryByRole("button", { name: "Editar" })).toBeNull();
    expect(dialogoEdicao.montado).toBe(false);
  });

  it.each<Role>(["agent", "manager", "admin"])(
    "%s vê o botão Editar e abre o diálogo ao clicar",
    async (role) => {
      papel.atual = role;
      const user = userEvent.setup();
      abrirFicha();

      const botaoEditar = screen.getByRole("button", { name: "Editar" });
      expect(botaoEditar).toBeInTheDocument();
      await user.click(botaoEditar);
      expect(dialogoEdicao.aberto).toBe(true);
      expect(screen.getByRole("dialog", { name: "Editar contato" })).toBeInTheDocument();
    },
  );

  it("contato anonimizado continua sem o botão Editar mesmo para admin", () => {
    papel.atual = "admin";
    abrirFicha({ is_anonymized: true, anonymized_at: "2026-10-02T12:00:00.000Z" });

    expect(screen.queryByRole("button", { name: "Editar" })).toBeNull();
    expect(dialogoEdicao.montado).toBe(false);
  });

  it("suporte somente-leitura continua sem o botão Editar", () => {
    papel.atual = "admin";
    sessao.support = { access_mode: "support_readonly" };
    abrirFicha();

    expect(screen.queryByRole("button", { name: "Editar" })).toBeNull();
    expect(dialogoEdicao.montado).toBe(false);
  });
});
