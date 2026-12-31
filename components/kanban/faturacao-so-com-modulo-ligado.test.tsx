/**
 * O PORTÃO DA INSTALAÇÃO NA TELA (#6420, fatia 1) — o módulo
 * `faturacao_do_negocio` desligado (o padrão de fábrica) é a seção ausente no
 * diálogo do negócio e no dossiê; ligado, ela aparece nos dois.
 *
 * A API recusa o corpo com `billing_*` com o módulo desligado em
 * `tests/unit/negocio-fatura-para-a-empresa.test.ts`; aqui é a tela.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Stage } from "@/lib/kanban/types";

let modulosLigados: string[] = [];

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => modulosLigados,
  useActiveOrg: () => ({ currency: "BRL", country: "BR", role: "agent", orgId: "org-1" }),
  useAuth: () => ({ user: { id: "usuario-eu" }, activeOrg: null }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/components/inbox/ContactTagsEditor", () => ({ ContactTagsEditor: () => null }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useEditLead: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { EditLeadDialog } from "@/components/kanban/EditLeadDialog";
import { LeadFieldsForm } from "@/components/kanban/LeadFieldsForm";

const FUNIL = "11111111-1111-4111-8111-111111111111";
const ETAPA = "22222222-2222-4222-8222-222222222222";
const LEAD_ID = "44444444-4444-4444-8444-444444444444";

const STAGE: Stage = {
  id: ETAPA,
  organization_id: "org-1",
  pipeline_id: FUNIL,
  name: "Novo",
  slug: "novo",
  position: 0,
  color: null,
  is_won: false,
  is_lost: false,
  is_archived: false,
  expected_duration_hours: null,
};

function negocio() {
  return {
    id: LEAD_ID,
    organization_id: "org-1",
    pipeline_id: FUNIL,
    stage_id: ETAPA,
    title: "Plano clínica",
    description: null,
    value_cents: 300000,
    recurring_value_cents: null,
    recurring_period: null,
    recurring_months: null,
    currency: "BRL",
    expected_close_date: null,
    tags: [],
    custom_fields: {},
  } as never;
}

function comQuery(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  modulosLigados = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("faturação do negócio — portão do módulo na tela", () => {
  it("desligado: nem o diálogo nem o dossiê mostram «Faturar a» ou os campos da empresa", async () => {
    comQuery(<EditLeadDialog open onOpenChange={vi.fn()} lead={negocio()} pipelineId={FUNIL} />);
    await screen.findByLabelText("Título");
    expect(screen.queryByText("Faturar a")).toBeNull();
    expect(screen.queryByLabelText("Razão social")).toBeNull();
    cleanup();

    comQuery(
      <LeadFieldsForm lead={negocio()} pipelineId={FUNIL} fieldDefs={[]} onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(await screen.findByLabelText("Título")).toBeTruthy();
    expect(screen.queryByText("Faturar a")).toBeNull();
    expect(screen.queryByLabelText("Razão social")).toBeNull();
  });

  it("ligado: a seção aparece no diálogo do negócio e no dossiê", async () => {
    modulosLigados = ["faturacao_do_negocio"];
    comQuery(<EditLeadDialog open onOpenChange={vi.fn()} lead={negocio()} pipelineId={FUNIL} />);
    expect(await screen.findByText("Faturar a")).toBeTruthy();
    expect(screen.getByLabelText("O próprio contato")).toBeChecked();
    cleanup();

    comQuery(
      <LeadFieldsForm lead={negocio()} pipelineId={FUNIL} fieldDefs={[]} onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(await screen.findByText("Faturar a")).toBeTruthy();
    expect(screen.getByLabelText("O próprio contato")).toBeChecked();
  });
});
