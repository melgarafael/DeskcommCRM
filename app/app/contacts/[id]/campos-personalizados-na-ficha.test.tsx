/**
 * A FICHA DO CONTATO MOSTRA OS CAMPOS PERSONALIZADOS EM LEITURA (#5256).
 *
 * O valor do campo de escopo `contato` morava em `contacts.custom_fields` e só
 * aparecia no diálogo de edição. Aqui a ficha de verdade é renderizada (mesmo
 * molde de `ficha-mostra-os-links`) e provam-se os três tipos que o editor
 * grava de jeitos diferentes, mais os dois casos de ausência:
 *
 *  1. texto, dinheiro e data aparecem com o RÓTULO da definição e o valor
 *     FORMATADO — moeda na moeda da organização e data em `dd/MM/yyyy`, nunca
 *     o `1250.5` nem o `2026-03-15` crus do banco;
 *  2. campo vazio (branco) não vira linha — nada de "Rótulo: —";
 *  3. contato sem nenhum campo preenchido não desenha a seção.
 *
 * A ordem das linhas é a do funil: a definição manda na ordem, não o objeto do
 * banco.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { ContactDetailClient } from "@/app/app/contacts/[id]/_client";
import type { Contact } from "@/lib/types/contacts";

const ORG = {
  orgId: "org-1",
  name: "Loja",
  role: "admin",
  cliente_pela_agenda: false,
  currency: "BRL",
};
const USER = { id: "u-1", is_platform_admin: false, support: null };

/** As definições do escopo `contato`, na ordem em que o funil as declara. */
const CAMPOS_DO_CONTATO = [
  { key: "profissao", label: "Profissão", type: "text", escopo: "contato" },
  { key: "orcamento", label: "Orçamento", type: "currency", escopo: "contato" },
  { key: "data_retorno", label: "Data de retorno", type: "date", escopo: "contato" },
  { key: "observacao", label: "Observação", type: "text", escopo: "contato" },
];

vi.mock("@/components/pagamentos/CobrancasDoCliente", () => ({ CobrancasDoCliente: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ORG,
  useAuth: () => ({ user: USER, activeOrg: ORG }),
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
  useDefaultPipeline: () => ({
    data: { pipeline: { settings: { fields: CAMPOS_DO_CONTATO } }, stages: [] },
  }),
}));
vi.mock("@/components/contacts/TimelineView", () => ({ TimelineView: () => null }));
vi.mock("@/components/contacts/EditContactDialog", () => ({ EditContactDialog: () => null }));
vi.mock("@/components/contacts/AnonymizeDialog", () => ({ AnonymizeDialog: () => null }));
vi.mock("@/components/contacts/PropostasDeDado", () => ({ PropostasDeDado: () => null }));
vi.mock("@/components/kanban/ConversaNoDossie", () => ({ ConversaNoDossie: () => null }));
vi.mock("@/components/voice/DialButton", () => ({ DialButton: () => null }));

const BASE = {
  id: "c-1",
  organization_id: "org-1",
  name: "Joana Prado",
  display_name: "Joana",
  email: null,
  email_normalized: null,
  phone_number: "+551****8888",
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

function abrirFicha(customFields: Record<string, unknown>) {
  contato = { ...BASE, custom_fields: customFields };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const comQuery = (ui: ReactNode) => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
  render(comQuery(<ContactDetailClient contactId="c-1" />));
  // Controle de vacuidade: a ficha renderizou, então as ausências abaixo são
  // ausências de verdade, e não de uma tela que não montou.
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Joana");
}

/** A seção "Campos personalizados" — `null` quando ela não aparece. */
function secaoDosCampos(): HTMLElement | null {
  return screen.queryByTestId("campos-personalizados");
}

/** Os rótulos das linhas, na ordem em que a seção as desenhou. */
function rotulosDasLinhas(secao: HTMLElement): string[] {
  return Array.from(secao.querySelectorAll("dt")).map((dt) => dt.textContent ?? "");
}

describe("os campos personalizados na ficha do contato", () => {
  it("⭐ texto, dinheiro e data aparecem com rótulo e valor formatado, na ordem do funil", () => {
    abrirFicha({
      // Um campo vazio ANTES dos preenchidos: ele não pode nem aparecer nem
      // furar a ordem dos que aparecem.
      observacao: "",
      profissao: "Dentista",
      orcamento: 1234.5,
      data_retorno: "2026-03-15",
    });

    const secao = secaoDosCampos();
    expect(secao).not.toBeNull();
    const rotulos = rotulosDasLinhas(secao as HTMLElement);
    expect(rotulos).toEqual(["Profissão", "Orçamento", "Data de retorno"]);

    // Texto: como foi digitado.
    const linhaTexto = screen.getByText("Profissão", { selector: "dt" }).parentElement as HTMLElement;
    expect(linhaTexto).toHaveTextContent("Dentista");

    // Dinheiro: 1234.5 GRAVADO no jsonb (unidades da moeda, como o editor
    // grava) sai na moeda da organização — nunca "1234.5".
    const linhaDinheiro = screen.getByText("Orçamento", { selector: "dt" }).parentElement as HTMLElement;
    expect(linhaDinheiro).toHaveTextContent(/1\.234,50/);
    expect(linhaDinheiro).toHaveTextContent("R$");
    expect(linhaDinheiro).not.toHaveTextContent("1234.5");

    // Data: o ISO do `input type="date"` vira dd/MM/yyyy, sem deslocar o dia.
    const linhaData = screen.getByText("Data de retorno", { selector: "dt" })
      .parentElement as HTMLElement;
    expect(linhaData).toHaveTextContent("15/03/2026");
  });

  it("campo vazio não aparece", () => {
    abrirFicha({ profissao: "Dentista", observacao: "   " });

    const secao = secaoDosCampos();
    expect(secao).not.toBeNull();
    expect(screen.getByText("Profissão", { selector: "dt" })).toBeInTheDocument();
    expect(screen.queryByText("Observação", { selector: "dt" })).toBeNull();
  });

  it("contato sem nenhum campo preenchido não desenha a seção", () => {
    abrirFicha({});

    expect(secaoDosCampos()).toBeNull();
    expect(screen.queryByText("Campos personalizados")).toBeNull();
  });
});
