/**
 * A FICHA DO CLIENTE EM DESPLEGABLES (fork, dez/2026) — substitui o teste das
 * quatro abas (#5472).
 *
 * O que este arquivo prende: (1) cada módulo do catálogo vive em EXATAMENTE um
 * desplegable (a carteira, no topo fixo), nenhum se perde; (2) os desplegables
 * abrem e fecham cada um por conta própria; (3) a vista simples mostra só o que
 * a empresa liga e oferece o caminho para a ficha toda; (4) a completa mostra
 * tudo.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { MODULOS_DA_LATERAL } from "@/lib/inbox/modulos-da-lateral";

const ORG = "00000000-0000-4000-8000-0000000005aa";
const CONTATO = "c0000000-0000-4000-8000-000000000001";
const CONVERSA = "cv-1";
const MARIA = "d0000000-0000-4000-8000-00000000000a";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));

vi.mock("@/components/inbox/TarefasDaDemanda", () => ({ TarefasDaDemanda: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u-eu", support: null, is_platform_admin: false },
    activeOrg: { orgId: ORG, name: "Org", role: "manager", currency: "BRL" },
  }),
  usePermission: () => true,
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => h.get(...args),
    post: (...args: unknown[]) => h.post(...args),
    patch: (...args: unknown[]) => h.patch(...args),
  },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false, isLoading: false }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({ useContactTagVocabulary: () => ({ data: [] }) }));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({ useUpdateContact: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/components/contacts/RoteirosDoContato", () => ({ RoteirosDoContato: () => null }));

// O `Select` do Radix pede estas APIs do navegador, que o jsdom não implementa.
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();

vi.mock("@/app/actions/inbox/vistaDaPessoa", () => ({
  salvarVistaDaPessoa: vi.fn(async (v: string) => ({ ok: true, vista: v })),
}));

import { CRMSidePanel } from "./CRMSidePanel";
import { VistaProvider } from "./vista-context";
import type { Vista } from "@/lib/inbox/vista";

const conversa = {
  id: CONVERSA,
  organization_id: ORG,
  contact_id: CONTATO,
  status: "open",
  tags: [],
  assigned_to_user_id: null,
  bot_silenced_until: null,
  service_revision: 1,
  current_demanda_id: null,
  channel_sessions: null,
  contacts: {
    id: CONTATO,
    display_name: "Fulana de Tal",
    name: null,
    phone_number: "5511999887766",
    tags: [],
    is_anonymized: false,
  },
} as unknown as ConversationWithContact;

/** Um negócio em aberto: sem ele não há cartão em destaque nem "Vendas". */
const NEGOCIO = {
  id: "l-1",
  title: "Empreendimento Aurora",
  status: "open",
  value_cents: 250000,
  currency: "BRL",
  updated_at: "2026-12-01T12:00:00Z",
  pipeline_id: "p-1",
  stage_id: "s-1",
  custom_fields: {},
  field_defs: [],
  funil_nome: "Vendas",
  etapa_nome: "Proposta",
  etapas_do_funil: [
    { id: "s-1", name: "Proposta", is_won: false, is_lost: false },
    { id: "s-2", name: "Fechamento", is_won: false, is_lost: false },
  ],
};

const RESUMO = {
  data: {
    leads: [NEGOCIO],
    orders: [],
    activities: [],
    demandas: [],
    fatos: [],
    historico: [],
    recusa_de_ofertas: null,
  },
};

beforeEach(() => {
  h.get.mockReset();
  h.post.mockReset();
  h.patch.mockReset();
  h.get.mockImplementation(async (url?: string) => {
    const bruto = String(url ?? "");
    if (bruto.includes("/carteira")) {
      return { data: { contact_id: CONTATO, dono_user_id: MARIA, qualificado: true, pode_alterar: true } };
    }
    if (bruto.includes("team/assignable")) {
      return { data: [{ user_id: MARIA, role: "agent", full_name: "Maria Vendas" }] };
    }
    if (bruto.includes("crm-summary")) return RESUMO;
    return { data: [] };
  });
  h.post.mockResolvedValue({ data: { updated_count: 1 } });
});

function montar(vista: Vista = "completa") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <VistaProvider inicial={vista}>
        <CRMSidePanel conversation={conversa} />
      </VistaProvider>
    </QueryClientProvider>,
  );
}

const SECAO_ESPERADA: Record<string, string> = {
  leads: "negocio", compras: "negocio", pedidos: "negocio",
  anotacoes: "notas",
  demandas: "negocio", tarefas: "tarefas",
  tags: "etiquetas",
  contato: "contato", anuncio: "contato", "perfil-enriquecido": "contato",
  followup: "automacao", memoria: "automacao", roteiros: "automacao",
  atividade: "historico", acervo: "historico",
};

/** Os cabeçalhos dos desplegables (não os botões de dentro dos blocos). */
const cabecalhos = () =>
  Array.from(
    screen
      .getByTestId("inbox-desplegables-do-contato")
      .querySelectorAll<HTMLElement>(":scope > ul > li > button"),
  ).map((b) => b.textContent);

const secaoDe = (el: Element): string =>
  el.closest<HTMLElement>("[data-secao]")?.dataset.secao ?? "fora";

describe("ficha em desplegables — vista completa", () => {
  it("o topo fixo traz avatar, nome e telefone; a carteira vem logo depois, fora do topo fixo", async () => {
    montar();
    const topo = await screen.findByTestId("inbox-topo-do-contato");
    expect(within(topo).getByText("Fulana de Tal")).toBeInTheDocument();
    expect(within(topo).getByText(phoneForDisplay("5511999887766"))).toBeInTheDocument();
    expect(topo.querySelector('[data-testid="inbox-avatar-do-contato"]')).not.toBeNull();
    // Auditoria de design (M3): a carteira deixou o topo fixo — a tarjeta de
    // etapa vem antes dela e, presa, tomaria 60% da altura da ficha.
    const carteira = await screen.findByTestId("inbox-bloco-carteira");
    expect(topo.contains(carteira)).toBe(false);
    await waitFor(() => expect(within(carteira).getByTestId("carteira-seletor")).toBeInTheDocument());
  });

  it("os sete desplegables existem, e cada módulo está em exatamente um", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");
    await waitFor(() => expect(screen.queryByTestId("inbox-vendas")).not.toBeNull());

    expect(cabecalhos()).toEqual([
      "Negócio e plano",
      "Notas",
      "Tarefas",
      "Etiquetas do bot",
      "Contato e anúncio",
      "Automação",
      "Histórico e acervo",
    ]);

    for (const id of MODULOS_DA_LATERAL) {
      const el = document.querySelectorAll(`[data-modulo="${id}"]`);
      expect(el.length, `o módulo "${id}" deveria aparecer uma vez`).toBe(1);
      if (id === "carteira") {
        expect(el[0]!.closest('[data-testid="inbox-topo-do-contato"]')).toBeNull();
        expect(el[0]!.closest("[data-secao]")).toBeNull();
      } else if (SECAO_ESPERADA[id]) {
        expect(secaoDe(el[0]!), `o módulo "${id}"`).toBe(SECAO_ESPERADA[id]);
      }
    }
  });

  it("cada desplegable abre e fecha por conta própria", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");
    const u = userEvent.setup();
    const botao = (nome: string) =>
      within(screen.getByTestId("inbox-desplegables-do-contato")).getByRole("button", { name: nome });

    // Começa só com Negócio aberto.
    expect(botao("Negócio e plano").getAttribute("aria-expanded")).toBe("true");
    expect(botao("Notas").getAttribute("aria-expanded")).toBe("false");

    await u.click(botao("Notas"));
    // Abrir um NÃO fecha o outro.
    expect(botao("Notas").getAttribute("aria-expanded")).toBe("true");
    expect(botao("Negócio e plano").getAttribute("aria-expanded")).toBe("true");

    await u.click(botao("Notas"));
    expect(botao("Notas").getAttribute("aria-expanded")).toBe("false");
    expect(botao("Negócio e plano").getAttribute("aria-expanded")).toBe("true");
  });

  it("o cartão do negócio vem em destaque com a etapa alterável ali mesmo", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");
    const destaque = await screen.findByTestId("inbox-negocio-em-destaque");
    expect(within(destaque).getByText("Empreendimento Aurora")).toBeInTheDocument();
    const seletor = within(destaque).getByTestId("inbox-etapa-do-negocio");
    const u = userEvent.setup();
    await u.click(within(seletor).getByRole("combobox", { name: "Etapa do funil" }));
    await u.click(await screen.findByRole("option", { name: "Fechamento" }));
    await waitFor(() =>
      expect(h.post).toHaveBeenCalledWith("/api/v1/leads/bulk", {
        action: "move",
        lead_ids: ["l-1"],
        params: { stage_id: "s-2" },
      }),
    );
  });

  it("um único bloco `tags` desenha as duas fontes, com o rótulo discreto de cada uma", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");
    const blocos = Array.from(document.querySelectorAll('[data-modulo^="tags"]')).map((el) =>
      el.getAttribute("data-modulo"),
    );
    expect(blocos).toEqual(["tags"]);
    // O desplegable "Etiquetas do bot" nasce fechado: abre antes de olhar dentro.
    await userEvent.setup().click(
      within(screen.getByTestId("inbox-desplegables-do-contato")).getByRole("button", {
        name: "Etiquetas do bot",
      }),
    );
    const bloco = document.querySelector<HTMLElement>('[data-modulo="tags"]')!;
    expect(within(bloco).getByText("Do contato")).toBeInTheDocument();
    expect(within(bloco).getByText("Desta conversa")).toBeInTheDocument();
    expect(within(bloco).getByRole("button", { name: "Tags do contato" })).toBeInTheDocument();
    expect(within(bloco).getByLabelText("Adicionar tag à conversa")).toBeInTheDocument();
  });
});

describe("ficha em desplegables — vista simples", () => {
  it("mostra só Negócio e plano e Notas, e oferece o caminho para a ficha toda", async () => {
    montar("simples");
    await screen.findByTestId("inbox-topo-do-contato");
    expect(cabecalhos()).toEqual(["Negócio e plano", "Notas"]);

    // Nada foi apagado: o botão leva à vista completa e os outros cinco voltam.
    const ver = screen.getByTestId("inbox-ver-toda-a-ficha");
    expect(ver.textContent).toContain("(5)");
    const u = userEvent.setup();
    await u.click(ver);
    await waitFor(() => expect(cabecalhos()).toHaveLength(7));
    expect(screen.queryByTestId("inbox-ver-toda-a-ficha")).toBeNull();
  });
});
