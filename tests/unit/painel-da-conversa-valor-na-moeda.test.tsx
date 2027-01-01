import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

/**
 * O painel da conversa escreve o valor do negócio no formato da MOEDA (doc 597).
 *
 * O defeito: o valor único saía de um `formatMoney` local com `"pt-BR"` fixo, e a
 * mensalidade ao lado, de `formatValorDoNegocio` (a moeda escolhe). Negócio em
 * dólar saía `US$ 1.234,56 + $1,234.56/mês` — o mesmo dinheiro de dois jeitos na
 * mesma linha, em qualquer idioma do painel.
 */

const CONTACT = "c0000000-0000-4000-8000-000000000001";

const conversation = {
  id: "cv-1",
  organization_id: "org-1",
  contact_id: CONTACT,
  tags: [],
  contacts: { id: CONTACT, display_name: "Fulana", name: null, phone_number: "5511999", tags: [] },
} as unknown as React.ComponentProps<typeof CRMSidePanel>["conversation"];

function leadRow(id: string, currency: string, valueCents: number | null = 123_456) {
  return {
    id, title: "Plano anual", status: "open", value_cents: valueCents, currency,
    recurring_value_cents: valueCents, recurring_period: "monthly",
    updated_at: "2026-09-15T12:00:00Z", pipeline_id: `p-${id}`, custom_fields: {}, field_defs: [],
    funil_nome: "Vendas", etapa_nome: "Proposta enviada", tags: [],
  };
}

const get = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: (...args: unknown[]) => get(...args), post: vi.fn(), patch: vi.fn() },
}));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false }),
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
vi.mock("@/components/inbox/TarefasDaDemanda", () => ({ TarefasDaDemanda: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useModulosLigados: () => [], useAuth: () => ({ user: { support: null } }) }));

function renderPainel(locale: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <IdiomaProvider locale={locale}>
      <QueryClientProvider client={client}>
        <CRMSidePanel conversation={conversation} />
      </QueryClientProvider>
    </IdiomaProvider>,
  );
}

function resposta(leads: unknown[]) {
  return { data: { leads, orders: [], activities: [], demandas: [], fatos: [], historico: [] } };
}

/** O `Intl` separa símbolo e número com espaço inquebrável; a régua é o texto lido. */
const texto = (el: HTMLElement) => (el.textContent ?? "").replace(/\s/g, " ");
const vezes = (s: string, trecho: string) => s.split(trecho).length - 1;

beforeEach(() => get.mockReset());

describe("painel da conversa — o valor do negócio no formato da moeda", () => {
  it.each([
    { locale: "pt-BR", currency: "USD", valor: "$1,234.56", outro: /US\$|1\.234,56/ },
    { locale: "en", currency: "USD", valor: "$1,234.56", outro: /US\$|1\.234,56/ },
    { locale: "es", currency: "USD", valor: "$1,234.56", outro: /US\$|1\.234,56/ },
    { locale: "en", currency: "BRL", valor: "R$ 1.234,56", outro: /1,234\.56|BRL/ },
    { locale: "es", currency: "BRL", valor: "R$ 1.234,56", outro: /1,234\.56|BRL/ },
  ])("um negócio em $currency, painel em $locale: valor único e mensalidade saem $valor", async ({ locale, currency, valor, outro }) => {
    get.mockResolvedValue(resposta([leadRow("l-1", currency)]));
    renderPainel(locale);

    const linha = texto(await screen.findByTestId("inbox-lead-unico-valor"));
    expect(vezes(linha, valor)).toBe(2);
    expect(linha).not.toMatch(outro);
  });

  it.each([
    { locale: "pt-BR", currency: "USD", valor: "$1,234.56" },
    { locale: "es", currency: "BRL", valor: "R$ 1.234,56" },
  ])("vários negócios em $currency, painel em $locale: cada linha sai $valor nos dois trechos", async ({ locale, currency, valor }) => {
    get.mockResolvedValue(resposta([leadRow("l-1", currency), leadRow("l-2", currency)]));
    renderPainel(locale);

    const um = texto(await screen.findByTestId("inbox-lead-l-1"));
    expect(vezes(um, valor)).toBe(2);
    expect(texto(screen.getByTestId("inbox-lead-recorrente-l-1"))).toContain(valor);
  });

  it("negócio sem valor mostra — no valor único", async () => {
    get.mockResolvedValue(resposta([leadRow("l-1", "USD", null)]));
    renderPainel("pt-BR");

    expect(texto(await screen.findByTestId("inbox-lead-unico-valor"))).toBe("—");
  });
});
