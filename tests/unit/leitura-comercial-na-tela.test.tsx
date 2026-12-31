import { readFileSync } from "node:fs";
import { join } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LeituraComercial } from "@/lib/leads/leitura-comercial";
import type { Lead } from "@/lib/types/leads";

/**
 * O CONSUMIDOR MÍNIMO DA LEITURA COMERCIAL (#4088) — a tela onde a nota e o
 * radar já aparecem.
 *
 * ─── O defeito que este arquivo prende ───────────────────────────────────────
 * A rota `GET /api/v1/leads/leitura-comercial` existia e ninguém a chamava: o
 * operador não alcançava a leitura em lugar nenhum. Aqui o dossiê (onde a NOTA
 * aparece) e a linha do radar (onde o RISCO aparece) exibem o indicador e os
 * motivos do negócio.
 *
 * ─── Por que o `apiClient` é dublado, e o hook NÃO ───────────────────────────
 * O hook `useLeituraComercial` é o real: a asserção de que a tela chama
 * `/api/v1/leads/leitura-comercial` (o dossiê com `lead_id`, o radar com a
 * lista) é a requisição que sai do navegador, não o argumento de um dublê. Se
 * alguém apagar o consumidor do dossiê ou do radar, os casos abaixo caem.
 */

const estado = vi.hoisted(() => ({ idioma: "pt" as "pt" | "es" }));
const linhaDoTempo = vi.hoisted(() => ({ itens: [] as Array<{ id: string; type: string }> }));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
const atRisk = vi.hoisted(() => ({ data: null as unknown }));
const leiturasDaRota = vi.hoisted(() => ({
  itens: [] as LeituraComercial[],
  /** O que só a busca por `lead_id` acha: fora dos 200 primeiros da lista. */
  foraDaLista: [] as LeituraComercial[],
}));

vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", async () => {
  const real = await vi.importActual<typeof import("@/lib/i18n/dicionario")>("@/lib/i18n/dicionario");
  return {
    useT: () => (texto: string) => (estado.idioma === "es" ? real.traduzir(texto, "es") : texto),
  };
});
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "u1", is_platform_admin: false, support: false }),
  useActiveOrg: () => ({ role: "manager" }),
  usePermission: () => false,
}));
vi.mock("@/hooks/leads/useLeadTimeline", () => ({
  useLeadTimeline: () => ({
    itens: linhaDoTempo.itens,
    chegouAoVivo: new Set<string>(),
    isLoading: false,
    isError: false,
    realtimeStatus: "connected",
    seguranca: { divergencias: 0 },
  }),
}));
vi.mock("@/hooks/leads/useContatosRelacionados", () => ({
  chaveDosContatosRelacionados: (leadId: string | null) => ["contatos-relacionados", leadId],
  useContatosRelacionados: () => ({ data: { data: [] }, isLoading: false, isError: false }),
}));
vi.mock("@/hooks/leads/useAtRiskLeads", () => ({
  useAtRiskLeads: () => ({ data: atRisk.data, isLoading: false }),
}));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("@/components/kanban/ContatoDoNegocio", () => ({ ContatoDoNegocio: () => null }));
vi.mock("@/components/inbox/AnotacoesDoCliente", () => ({ AnotacoesDoCliente: () => null }));
vi.mock("@/components/kanban/LeadFieldsForm", () => ({ LeadFieldsForm: () => null }));
vi.mock("@/components/kanban/TarefasDoNegocio", () => ({ TarefasDoNegocio: () => null }));
vi.mock("@/components/kanban/PropostasDoNegocio", () => ({ PropostasDoNegocio: () => null }));
vi.mock("@/components/kanban/ConversaNoDossie", () => ({ ConversaNoDossie: () => null }));
vi.mock("@/components/kanban/ScoreSlot", () => ({ ScoreSlot: () => null }));
vi.mock("@/components/kanban/OwnerBadge", () => ({ OwnerBadge: () => null }));
vi.mock("@/components/vendas/VendasDoNegocio", () => ({ VendasDoNegocio: () => null }));
vi.mock("@/components/pagamentos/CobrancasDoCliente", () => ({ CobrancasDoCliente: () => null }));
vi.mock("@/components/kanban/OutrosNegociosDoContato", () => ({ OutrosNegociosDoContato: () => null }));
vi.mock("@/components/kanban/ClassificacaoComercial", () => ({ ClassificacaoComercial: () => null }));
vi.mock("@/components/kanban/LeadTimeline", () => ({ LeadTimeline: () => null }));

import { LeadDossier } from "@/components/kanban/LeadDossier";
import { RiskRadarList } from "@/app/app/radar/_components/RiskRadarList";

const LEAD = {
  id: "lead-1",
  title: "Viagem Rio",
  contact_id: "contato-1",
  contact_phone: "+552****9999",
  value_cents: 250000,
  currency: "BRL",
  score: null,
  conversa: null,
  owner_kind: null,
  owner_user_id: null,
  owner_agent_id: null,
  owner_agent: null,
} as unknown as Lead;

const LEITURA: LeituraComercial = {
  lead_id: "lead-1",
  titulo: "Viagem Rio",
  contato_id: "contato-1",
  conversa_id: null,
  indicador: "risco",
  risco: "critico",
  horas_sem_atividade: 72,
  janela: { fria_horas: 24, critica_horas: 72 },
  score: {
    valor: null,
    faixa: null,
    motivo: "",
    sem_sinal: "sem_conteudo",
    formula_v: null,
    avaliado_em: "2026-12-19T12:00:00.000Z",
  },
  retorno_agendado_em: null,
  proximo_passo: null,
  motivos: [
    {
      tipo: "risco",
      frase: "sem resposta há muito tempo",
      pontos: null,
      origem: { tabela: "crm_leads", campo: "last_activity_at", registro_id: "lead-1" },
    },
    {
      tipo: "pontuacao",
      frase: "2 objeções em aberto",
      pontos: -8,
      origem: { tabela: "lead_checkpoints", campo: "objections", registro_id: "ck-1" },
    },
  ],
  faltas: [
    {
      codigo: "sem_conteudo",
      frase: "Falta conteúdo da conversa para calcular a nota (compromisso, objeção ou qualificação).",
      origem: { tabela: "lead_checkpoints", campo: "commitments,objections", registro_id: null },
    },
  ],
  modo: "somente_leitura",
};

const LEITURA_EM_ES: LeituraComercial = {
  ...LEITURA,
  motivos: [
    {
      tipo: "risco",
      frase: "sin respuesta hace mucho tiempo",
      pontos: null,
      origem: { tabela: "crm_leads", campo: "last_activity_at", registro_id: "lead-1" },
    },
  ],
};

function montarDossie(open = true) {
  return render(
    <LeadDossier
      open={open}
      onOpenChange={() => undefined}
      lead={LEAD}
      pipelineId="funil-1"
      fieldDefs={[]}
      stageName="Novo"
    />,
  );
}

const SEM_CONVERSA = {
  id: "lead-7",
  title: "Orçamento parado",
  contact_id: "c7",
  contact_name: "Ana",
  owner_user_id: null,
  owner_kind: null,
  owner_agent_id: null,
  owner_agent_name: null,
  assignee_kind: null,
  last_activity_at: null,
  hours_since_activity: 72,
  risk: "critico",
  in_flight: false,
  next_followup_at: null,
  conversation_id: null,
  pipeline_id: "p-42",
};

const LEITURA_DO_RADAR: LeituraComercial = {
  ...LEITURA,
  lead_id: "lead-7",
  titulo: "Orçamento parado",
};

function montarRadar() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RiskRadarList />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  estado.idioma = "pt";
  linhaDoTempo.itens = [];
  atRisk.data = null;
  leiturasDaRota.itens = [];
  leiturasDaRota.foraDaLista = [];
  api.get.mockImplementation((url: string) => {
    if (url.startsWith("/api/v1/leads/leitura-comercial")) {
      const leadId = new URL(url, "http://crm.local").searchParams.get("lead_id");
      const itens = leadId
        ? [...leiturasDaRota.itens, ...leiturasDaRota.foraDaLista].filter((l) => l.lead_id === leadId)
        : leiturasDaRota.itens;
      return Promise.resolve({
        data: { itens, gerado_em: "2026-12-19T12:00:00.000Z", modo: "somente_leitura" },
      });
    }
    return Promise.resolve({ data: null });
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a leitura comercial na tela — dossiê (onde a nota aparece)", () => {
  it("⭐ pede a rota nova e mostra o indicador e os motivos do negócio", async () => {
    leiturasDaRota.itens = [LEITURA];
    montarDossie();

    const bloco = await screen.findByTestId("leitura-comercial");
    expect(bloco.getAttribute("data-indicador")).toBe("risco");
    expect(within(bloco).getByText("Leitura comercial")).toBeInTheDocument();
    expect(within(bloco).getByTestId("leitura-indicador").textContent).toBe("Risco");
    expect(within(bloco).getByText("sem resposta há muito tempo")).toBeInTheDocument();
    expect(within(bloco).getByText("2 objeções em aberto")).toBeInTheDocument();
    expect(within(bloco).getByText("crm_leads.last_activity_at")).toBeInTheDocument();
    expect(within(bloco).getByTestId("leitura-falta").textContent).toContain(
      "Falta conteúdo da conversa para calcular a nota",
    );
    expect(api.get).toHaveBeenCalledWith("/api/v1/leads/leitura-comercial?lead_id=lead-1");
  });

  it("⭐ mostra a leitura do negócio que ficou FORA dos 200 primeiros da lista", async () => {
    leiturasDaRota.itens = Array.from({ length: 200 }, (_, i) => ({
      ...LEITURA,
      lead_id: `lead-parado-${i}`,
    }));
    leiturasDaRota.foraDaLista = [LEITURA];
    montarDossie();

    const bloco = await screen.findByTestId("leitura-comercial");
    expect(within(bloco).getByText("sem resposta há muito tempo")).toBeInTheDocument();
  });

  it("a gaveta fechada não busca a leitura", () => {
    montarDossie(false);
    const urls = api.get.mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url.includes("leitura-comercial"))).toEqual([]);
  });

  it("em inglês os rótulos do consumidor não caem no português", () => {
    const en = JSON.parse(
      readFileSync(join(process.cwd(), "lib/i18n/traducoes/en.json"), "utf8"),
    ) as Record<string, string>;
    expect(en["Leitura comercial"]).toBe("Sales insight");
    expect(en["Oportunidade"]).toBe("Opportunity");
    expect(en["Insuficiente"]).toBe("Insufficient data");
  });

  it("em espanhol os rótulos do consumidor saem traduzidos", async () => {
    estado.idioma = "es";
    leiturasDaRota.itens = [LEITURA_EM_ES];
    montarDossie();

    const bloco = await screen.findByTestId("leitura-comercial");
    expect(within(bloco).getByText("Lectura comercial")).toBeInTheDocument();
    expect(within(bloco).getByTestId("leitura-indicador").textContent).toBe("Riesgo");
    expect(within(bloco).getByText("sin respuesta hace mucho tiempo")).toBeInTheDocument();
  });

  it("não mostra a leitura de OUTRO negócio", async () => {
    leiturasDaRota.itens = [{ ...LEITURA, lead_id: "lead-outro" }];
    montarDossie();

    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(screen.queryByTestId("leitura-comercial")).toBeNull();
  });
});

describe("a leitura comercial na tela — radar (onde o risco aparece)", () => {
  it("⭐ mostra o indicador e os motivos na linha do negócio", async () => {
    atRisk.data = {
      items: [SEM_CONVERSA],
      counts: { critico: 1, em_risco: 0, em_voo: 0 },
      total: 1,
      sem_proximo_passo: [],
      total_sem_proximo_passo: 0,
      propostas_vencidas_sem_retomada: [],
      propostas_esperando_revisao: [],
    };
    leiturasDaRota.itens = [LEITURA_DO_RADAR];
    montarRadar();

    const linha = await screen.findByTestId("radar-item");
    const bloco = await within(linha).findByTestId("leitura-comercial");
    expect(bloco.getAttribute("data-indicador")).toBe("risco");
    expect(within(bloco).getByTestId("leitura-indicador").textContent).toBe("Risco");
    expect(within(bloco).getByText("sem resposta há muito tempo")).toBeInTheDocument();
    expect(within(bloco).getByText("2 objeções em aberto")).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith("/api/v1/leads/leitura-comercial?limite=200");
  });
});
