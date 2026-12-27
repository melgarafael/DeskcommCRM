/**
 * O PAINEL DO CONTATO EM QUATRO ABAS (#5472, itens 7 a 10).
 *
 * ─── O que este arquivo prende ──────────────────────────────────────────────
 *
 * No computador o painel do contato era UMA coluna de ~3.700 px: catorze
 * blocos empilhados, todos com o mesmo peso, e o dado mais usado por quem vende
 * (a etapa do negócio) lá embaixo, em "Negócios recentes". O alvo desta fatia
 * é CASCA e ORDEM — nenhum bloco se perde no caminho:
 *
 *   1. **Topo fixo** com avatar, nome, telefone e o seletor COMPACTO da
 *      carteira (sem o texto explicativo do cartão da ficha);
 *   2. **Quatro abas** — Resumo, Negócio, Atividade e Acervo — com `role`,
 *      `data-aba` e a aba selecionada declarada;
 *   3. **Os 14 blocos da issue**, cada um em EXATAMENTE uma aba (a carteira,
 *      que sobe para o topo fixo, é a única declarada fora das abas);
 *   4. **O cartão do negócio em destaque no Resumo**, com a etapa alterável ali
 *      mesmo, pelo caminho que já existe (`/api/v1/leads/bulk`, ação `move`);
 *   5. **Nada escondido no celular**: abaixo de `lg` o painel continua com
 *      todos os blocos visíveis — as abas agrupam, não escondem.
 *
 * A contagem é a prova central: 14 blocos achados na tela, 14 na lista da
 * issue. Um bloco que suma no caminho reprova pelo NOME dele.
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
  useModulosLigados: () => [],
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

import { CRMSidePanel } from "./CRMSidePanel";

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

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CRMSidePanel conversation={conversa} />
    </QueryClientProvider>,
  );
}

/**
 * OS BLOCOS DA ISSUE, nomeados como o autor da proposta os nomeou, e onde cada
 * um tem de estar. O `seletor` é o contrato que o painel já usa
 * (`data-modulo`) ou o `data-testid` do bloco que mora DENTRO de outro módulo
 * (Vendas, dentro de "Negócios recentes"). `"topo"` é o topo fixo — a carteira
 * sobe para lá (item 7 da proposta) e não pertence a aba nenhuma.
 *
 * ─── TREZE, e não catorze, desde a #5212 (item 3) ───────────────────────────
 *
 * A lista da proposta separava "Tags do contato" e "Tags da conversa" em dois
 * blocos. O item 3 da #5212 pede UM bloco com as duas fontes e um rótulo
 * discreto em cada uma, então os dois viraram o módulo `tags` — contá-los como
 * dois seria medir a tela de antes. Nenhum dos dois sumiu: o teste abaixo exige
 * as duas fontes DENTRO do bloco único.
 */
const BLOCOS_DA_ISSUE: Array<{ bloco: string; seletor: string; onde: string }> = [
  { bloco: "Contato", seletor: '[data-modulo="contato"]', onde: "resumo" },
  { bloco: "Anotações", seletor: '[data-modulo="anotacoes"]', onde: "resumo" },
  // Duas fontes, um bloco (#5212, item 3): as etiquetas do contato e as da
  // conversa no mesmo lugar, com "Do contato" e "Desta conversa" separando.
  { bloco: "Tags (contato + conversa)", seletor: '[data-modulo="tags"]', onde: "resumo" },
  { bloco: "Carteira", seletor: '[data-testid="inbox-bloco-carteira"]', onde: "topo" },
  { bloco: "Anúncio de origem", seletor: '[data-modulo="anuncio"]', onde: "negocio" },
  { bloco: "Sobre a empresa", seletor: '[data-modulo="perfil-enriquecido"]', onde: "negocio" },
  { bloco: "Demandas", seletor: '[data-modulo="demandas"]', onde: "negocio" },
  { bloco: "Follow-up", seletor: '[data-modulo="followup"]', onde: "negocio" },
  { bloco: "Memória", seletor: '[data-modulo="memoria"]', onde: "negocio" },
  { bloco: "Negócios recentes", seletor: '[data-modulo="leads"]', onde: "negocio" },
  { bloco: "Vendas", seletor: '[data-testid="inbox-vendas"]', onde: "negocio" },
  { bloco: "Atividade", seletor: '[data-modulo="atividade"]', onde: "atividade" },
  { bloco: "Acervo", seletor: '[data-modulo="acervo"]', onde: "acervo" },
];

const idDaAba = (el: Element): string =>
  el.closest<HTMLElement>("[data-aba]")?.dataset.aba ?? "fora-de-aba";

describe("#5472 — o painel do contato em quatro abas e topo fixo", () => {
  it("as quatro abas existem, com role, data-aba e a selecionada declarada", async () => {
    montar();

    // O topo fixo é a porta da entrega: sem ele, o resto nem é a mesma tela.
    const topo = await screen.findByTestId("inbox-topo-do-contato");
    expect(topo, "o painel do contato ainda é uma coluna única (components/inbox/CRMSidePanel.tsx): não há topo fixo").toBeInTheDocument();

    const abas = Array.from(document.querySelectorAll<HTMLElement>("[data-aba]"));
    expect(
      abas.map((a) => a.dataset.aba),
      "hoje o painel é uma coluna única (components/inbox/CRMSidePanel.tsx): não existem as quatro abas Resumo/Negócio/Atividade/Acervo",
    ).toEqual(["resumo", "negocio", "atividade", "acervo"]);

    for (const aba of abas) expect(aba.getAttribute("role")).toBe("tabpanel");

    const barra = within(topo).getByRole("tablist");
    const gatilhos = within(barra).getAllByRole("tab");
    expect(gatilhos.map((g) => g.textContent)).toEqual(["Resumo", "Negócio", "Atividade", "Acervo"]);

    // A aba selecionada é DECLARADA — e é a mesma cujo painel está ligado.
    const selecionada = gatilhos.find((g) => g.getAttribute("aria-selected") === "true");
    expect(selecionada, "nenhuma aba se declara selecionada (aria-selected)").toBeTruthy();
    expect(selecionada!.textContent).toBe("Resumo");
    expect(selecionada!.getAttribute("aria-controls")).toBe(
      abas.find((a) => a.dataset.aba === "resumo")!.id,
    );
    expect(abas.find((a) => a.dataset.aba === "resumo")!.getAttribute("aria-labelledby")).toBe(selecionada!.id);
  });

  it("o topo fixo traz avatar, nome, telefone e o seletor compacto da carteira", async () => {
    montar();

    const topo = await screen.findByTestId("inbox-topo-do-contato");
    expect(within(topo).getByText("Fulana de Tal")).toBeInTheDocument();
    // O telefone é o MESMO formatador da conversa (`phoneForDisplay`).
    expect(within(topo).getByText(phoneForDisplay("5511999887766"))).toBeInTheDocument();
    // O avatar é decoração: o nome ao lado é o texto que o leitor de tela lê.
    expect(topo.querySelector('[data-testid="inbox-avatar-do-contato"]')).not.toBeNull();

    // A carteira sobe para o topo, no cartão COMPACTO (mesmo componente da
    // ficha): o seletor continua gravando pela mesma porta.
    const carteira = within(topo).getByTestId("inbox-bloco-carteira");
    await waitFor(() => expect(within(carteira).getByTestId("carteira-seletor")).toBeInTheDocument());
    // O texto explicativo do cartão da ficha sai — é o que o mockup pede.
    expect(
      within(carteira).queryByText(/O vendedor dono deste cliente/),
      "o cartão da carteira no topo fixo ainda repete o texto explicativo da ficha",
    ).toBeNull();
  });

  it("os 14 blocos da issue: cada um em EXATAMENTE uma aba, nenhum perdido", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");

    // Blocos que moram dentro de outro (Vendas) só existem com negócio: a
    // espera é pela leitura do resumo, não por tempo.
    await waitFor(() => expect(screen.queryByTestId("inbox-vendas")).not.toBeNull());

    const achados: Array<{ bloco: string; onde: string }> = [];
    for (const { bloco, seletor, onde } of BLOCOS_DA_ISSUE) {
      const elementos = Array.from(document.querySelectorAll(seletor));
      expect(
        elementos.length,
        `o bloco "${bloco}" deveria aparecer uma vez só no painel — achei ${elementos.length}`,
      ).toBe(1);
      const destino = onde === "topo" ? "topo" : idDaAba(elementos[0]!);
      expect(destino, `o bloco "${bloco}" não está na aba "${onde}" (está em "${destino}")`).toBe(onde);
      if (onde === "topo") {
        expect(elementos[0]!.closest('[data-testid="inbox-topo-do-contato"]')).not.toBeNull();
      }
      achados.push({ bloco, onde: destino });
    }

    // A CONTAGEM, não a olhada: 13 blocos na lista da issue (14 menos as duas
    // tags que viraram um bloco só, #5212 item 3), 13 na tela.
    expect(achados.length, "a lista de blocos da issue tem de ter 13 itens").toBe(13);
    expect(
      new Set(achados.map((a) => a.bloco)).size,
      "os 13 blocos da issue precisam ser 13 blocos distintos — nenhum repetido no caminho",
    ).toBe(13);
  });

  it("nenhum módulo do catálogo se perde: os 17 aparecem uma vez, e só em uma aba", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");

    for (const id of MODULOS_DA_LATERAL) {
      const elementos = Array.from(document.querySelectorAll(`[data-modulo="${id}"]`));
      expect(elementos.length, `o módulo "${id}" sumiu do painel`).toBe(1);
    }

    const noTopo = Array.from(document.querySelectorAll<HTMLElement>("[data-modulo]"))
      .filter((el) => el.closest('[data-testid="inbox-topo-do-contato"]'))
      .map((el) => el.dataset.modulo);
    expect(noTopo, "só a carteira mora no topo fixo").toEqual(["carteira"]);

    const nasAbas = Array.from(document.querySelectorAll<HTMLElement>("[data-aba] [data-modulo]"));
    expect(nasAbas.length + noTopo.length, "todo módulo visível tem de estar no topo ou numa aba").toBe(
      MODULOS_DA_LATERAL.length,
    );
  });

  it("no Resumo, o cartão do negócio vem em destaque com a etapa alterável ali mesmo", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");

    const resumo = document.querySelector<HTMLElement>('[data-aba="resumo"]')!;
    const destaque = within(resumo).getByTestId("inbox-negocio-em-destaque");
    expect(within(destaque).getByText("Empreendimento Aurora")).toBeInTheDocument();

    // O caminho é o que JÁ existe: o seletor `EtapaDoNegocio` da entrega
    // anterior, movido para o destaque — não um segundo seletor na tela.
    const seletor = within(destaque).getByTestId("inbox-etapa-do-negocio");
    expect(seletor).toBeInTheDocument();
    expect(document.querySelectorAll('[data-testid="inbox-etapa-do-negocio"]').length).toBe(1);

    const u = userEvent.setup();
    await u.click(within(seletor).getByRole("combobox", { name: "Etapa do funil" }));
    await u.click(await screen.findByRole("option", { name: "Fechamento" }));

    // Mesma rota do quadro: `/api/v1/leads/bulk`, ação `move`.
    await waitFor(() =>
      expect(h.post).toHaveBeenCalledWith("/api/v1/leads/bulk", {
        action: "move",
        lead_ids: ["l-1"],
        params: { stage_id: "s-2" },
      }),
    );
  });

  it("CONTROLE — nada de bloco escondido: nenhum módulo cai dentro de [hidden]", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");

    // Abaixo de `lg` o painel continua mostrando TUDO (as abas agrupam, não
    // escondem). Esconder por `hidden` tiraria o bloco do celular e da árvore
    // de acessibilidade: o certo é a classe `lg:hidden` no painel não ativo.
    const escondidos = document.querySelectorAll("[hidden] [data-modulo], [data-modulo][hidden]");
    expect(
      escondidos.length,
      "há bloco dentro de [hidden]: no celular ele sumiria (o painel inativo usa lg:hidden, não hidden)",
    ).toBe(0);
  });
});

describe("#5472 — a troca de aba não perde o bloco", () => {
  it("clicar em Negócio leva a aba e o painel correspondente para o estado ativo", async () => {
    montar();
    const topo = await screen.findByTestId("inbox-topo-do-contato");
    const u = userEvent.setup();

    await u.click(within(topo).getByRole("tab", { name: "Negócio" }));

    const gatilho = within(topo).getByRole("tab", { name: "Negócio" });
    expect(gatilho.getAttribute("aria-selected")).toBe("true");
    const painel = document.querySelector<HTMLElement>('[data-aba="negocio"]')!;
    expect(painel.id).toBe(gatilho.getAttribute("aria-controls"));
    // E o bloco continua lá, uma vez só.
    expect(within(painel).getByTestId("inbox-campos-lead")).toBeInTheDocument();
  });
});

describe("#5212 item 3 — as etiquetas do contato e as da conversa num bloco só", () => {
  it("um único bloco `tags` desenha as duas fontes, com o rótulo discreto de cada uma", async () => {
    montar();
    await screen.findByTestId("inbox-topo-do-contato");

    // A primeira metade da prova: não existem dois blocos. Antes do item 3 o
    // painel desenhava `tags-do-contato` (aba Resumo) e `tags-da-conversa`
    // (aba Negócio) — a mesma coisa partida em dois, com duas entradas no
    // "Personalizar lateral".
    const blocos = Array.from(document.querySelectorAll('[data-modulo^="tags"]')).map((el) =>
      el.getAttribute("data-modulo"),
    );
    expect(blocos, "o painel ainda separa as etiquetas em dois blocos").toEqual(["tags"]);

    // A segunda: nada se perdeu na fusão. As duas fontes continuam dentro do
    // bloco, cada uma com o seu rótulo — quem tira uma etiqueta sabe de quem
    // ela é (a do contato vale para todo o histórico, a da conversa só aqui).
    const bloco = document.querySelector<HTMLElement>('[data-modulo="tags"]')!;
    expect(bloco).not.toBeNull();
    expect(within(bloco).getByText("Do contato")).toBeInTheDocument();
    expect(within(bloco).getByText("Desta conversa")).toBeInTheDocument();
    expect(within(bloco).getByRole("button", { name: "Tags do contato" })).toBeInTheDocument();
    // O editor da conversa é o de sempre, com o campo que o e2e preenche.
    expect(within(bloco).getByLabelText("Adicionar tag à conversa")).toBeInTheDocument();
  });
});
