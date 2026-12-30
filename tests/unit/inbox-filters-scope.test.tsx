/**
 * G4-02 — Inbox com escopo (acceptance 1 e 4). Prova que a visão 'Todas' é
 * ocultada para `agent` em modo own* e visível para manager/admin/viewer, e que
 * as contagens por visão são renderizadas a partir do hook RLS-scoped
 * (useConversationCounts → /api/v1/conversations/counts, client user-scoped).
 *
 * A garantia REAL de escopo (agent forçando ?filter=all não vaza) é da RLS —
 * provada em tests/invariants/gov-5b-inbox-scope-counts.test.ts (contagem sob a
 * role agent = escopo, não total da org). Aqui é a superfície de UI.
 *
 * O segundo bloco cobre o SELETOR DE NÚMERO, que ganhou comportamento quando o
 * canal excluído sumiu da listagem: o alternador some com o penúltimo número, e
 * some junto com ele o único controle capaz de desfazer um filtro que continua
 * valendo — inbox filtrado, às vezes vazio, sem nada na tela dizendo por quê.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { InboxFilters, visibleInboxTabs, type InboxFiltersValue } from "@/components/inbox/InboxFilters";
import type * as CanaisModule from "@/hooks/channels/useChannelSessions";
import type { ChannelSession } from "@/hooks/channels/useChannelSessions";
import type { ActiveOrg } from "@/lib/auth/types";

const activeOrgRef: { current: ActiveOrg | null } = { current: null };
/** `undefined` = listagem ainda carregando (ou que falhou) — não é "zero canais". */
const canaisRef: { current: ChannelSession[] | undefined } = { current: [] };

vi.mock("@/hooks/inbox/useMinhasNaoLidas", () => ({
  useMinhasNaoLidas: () => ({ data: 0 }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: activeOrgRef.current }),
}));
// Só a listagem é dublada: `channelLabel` do módulo real é o que resolve o rótulo
// de cada opção do seletor, e é parte do que está sob teste aqui.
vi.mock("@/hooks/channels/useChannelSessions", async (original) => {
  const real = await original<typeof CanaisModule>();
  return { ...real, useChannelSessions: () => ({ data: canaisRef.current }) };
});
/** `undefined` = vocabulário ainda carregando — não é "zero etiquetas". */
const tagsRef: { current: string[] | undefined } = { current: [] };
/** A OUTRA caixa: marcadores do contato. Separada para os casos da união. */
const tagsDoContatoRef: { current: string[] | undefined } = { current: [] };
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useConversationTagVocabulary: () => ({ data: tagsRef.current }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: tagsDoContatoRef.current }),
}));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({ data: { unassigned: 3, mine: 2, all: 5 } }),
}));

const VALUE: InboxFiltersValue = { tab: "unassigned", search: "", onlyUnread: false };

function setOrg(role: ActiveOrg["role"], visibility_mode: ActiveOrg["visibility_mode"]) {
  activeOrgRef.current = { orgId: "org-1", name: "Org", role, visibility_mode };
}

function canal(over: Partial<ChannelSession> = {}): ChannelSession {
  return {
    id: "canal-1",
    waha_session_name: "org_1111_aaa",
    display_name: "Vendas",
    phone_number: "5511999999999",
    status: "WORKING",
    status_reason: null,
    last_health_check_at: null,
    last_status_change_at: null,
    daily_message_limit: 250,
    is_warmup_complete: null,
    created_at: "2026-08-01T00:00:00Z",
    ...over,
  };
}

const SELETOR = "Filtrar por número de WhatsApp";

beforeEach(() => {
  setOrg("agent", "own_and_unassigned");
  canaisRef.current = [];
  tagsRef.current = [];
  tagsDoContatoRef.current = [];
});
afterEach(cleanup);

describe("visibleInboxTabs (lógica pura de visões)", () => {
  it("agent em own_and_unassigned NÃO vê 'all'", () => {
    expect(visibleInboxTabs("agent", "own_and_unassigned")).not.toContain("all");
  });
  it("agent em 'own' NÃO vê 'all'", () => {
    expect(visibleInboxTabs("agent", "own")).not.toContain("all");
  });
  it("agent em 'own_and_sector' VÊ 'all' (é onde aparece a conversa do colega do setor)", () => {
    expect(visibleInboxTabs("agent", "own_and_sector")).toContain("all");
  });
  it("agent em 'all' VÊ 'all'", () => {
    expect(visibleInboxTabs("agent", "all")).toContain("all");
  });
  it("manager sempre vê 'all' (org-wide read)", () => {
    expect(visibleInboxTabs("manager", "own")).toContain("all");
  });
  it("viewer sempre vê 'all' (org-wide read)", () => {
    expect(visibleInboxTabs("viewer", "own")).toContain("all");
  });
  it("admin sempre vê 'all'", () => {
    expect(visibleInboxTabs("admin", "own")).toContain("all");
  });
  it("as 3 visões nomeadas existem (Minhas/Fila/Todas) para manager", () => {
    const tabs = visibleInboxTabs("manager", "own_and_unassigned");
    expect(tabs).toEqual(expect.arrayContaining(["mine", "unassigned", "all"]));
  });
});

describe("InboxFilters render — 3 visões + escopo", () => {
  it("centraliza a aba selecionada e indica as abas fora da coluna", () => {
    setOrg("manager", "all");
    let onResize: ResizeObserverCallback = () => {};
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) { onResize = callback; }
      observe() {}
      disconnect = disconnect;
    });

    try {
      const onChange = vi.fn();
      const { rerender } = render(<InboxFilters value={VALUE} onChange={onChange} />);
      const list = screen.getByRole("tablist");
      let width = 180;
      Object.defineProperty(list, "clientWidth", { configurable: true, get: () => width });
      Object.defineProperty(list, "scrollWidth", { configurable: true, value: 520 });
      vi.spyOn(list, "getBoundingClientRect").mockReturnValue({ left: 0 } as DOMRect);
      const all = screen.getByRole("tab", { name: /Todas/ });
      Object.defineProperty(all, "offsetWidth", { configurable: true, value: 40 });
      vi.spyOn(all, "getBoundingClientRect").mockImplementation(
        () => ({ left: 210 - list.scrollLeft }) as DOMRect,
      );
      rerender(<InboxFilters value={{ ...VALUE, tab: "all" }} onChange={onChange} />);
      expect(list.scrollLeft).toBe(140);
      expect(screen.getByRole("button", { name: "Aba anterior" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Próxima aba" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Próxima aba" }));
      expect(onChange).toHaveBeenCalledWith({ ...VALUE, tab: "closed" });

      width = 260;
      act(() => onResize([], {} as ResizeObserver));
      expect(list.scrollLeft).toBe(100);

      const archived = screen.getByRole("tab", { name: /Arquivadas/ });
      Object.defineProperty(archived, "offsetWidth", { configurable: true, value: 60 });
      vi.spyOn(archived, "getBoundingClientRect").mockImplementation(
        () => ({ left: 430 - list.scrollLeft }) as DOMRect,
      );
      rerender(<InboxFilters value={{ ...VALUE, tab: "archived" }} onChange={onChange} />);
      expect(list.scrollLeft).toBe(260);
      expect(screen.getByRole("button", { name: "Aba anterior" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Próxima aba" })).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /Arquivadas/ })).toHaveAttribute("data-state", "active");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(disconnect).toHaveBeenCalled();
  });

  it("agent em modo own*: mostra Minhas e Fila, esconde Todas", () => {
    setOrg("agent", "own_and_unassigned");
    render(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(screen.getByRole("tab", { name: /Minhas/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Fila/ })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Todas/ })).not.toBeInTheDocument();
  });

  it("manager: mostra Todas", () => {
    setOrg("manager", "own_and_unassigned");
    render(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(screen.getByRole("tab", { name: /Todas/ })).toBeInTheDocument();
  });

  it("contagens por visão são renderizadas (Fila=3, Minhas=2)", () => {
    setOrg("manager", "all");
    render(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(screen.getByRole("tab", { name: /Fila/ })).toHaveTextContent("3");
    expect(screen.getByRole("tab", { name: /Minhas/ })).toHaveTextContent("2");
    expect(screen.getByRole("tab", { name: /Todas/ })).toHaveTextContent("5");
  });
});

describe("InboxFilters — seletor de número e o filtro órfão", () => {
  it("um número só: não há o que alternar, o seletor não aparece", () => {
    setOrg("manager", "all");
    canaisRef.current = [canal()];
    render(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(screen.queryByLabelText(SELETOR)).not.toBeInTheDocument();
  });

  it("dois números: o seletor aparece com os dois", () => {
    setOrg("manager", "all");
    canaisRef.current = [canal(), canal({ id: "canal-2", display_name: "Suporte" })];
    render(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(screen.getByLabelText(SELETOR)).toBeInTheDocument();
  });

  /**
   * ⭐ O caso que o canal excluído criou: sobrou UM número, o filtro aponta para
   * o que sumiu. Pela regra dos "2+" o seletor sumiria levando junto o único
   * jeito de voltar para "Todos os números" — e o inbox seguiria filtrado,
   * possivelmente vazio, sem nada na tela explicando.
   */
  it("filtro aponta para número que saiu da lista: o seletor FICA e nomeia o número removido", () => {
    setOrg("manager", "all");
    canaisRef.current = [canal()];
    render(
      <InboxFilters value={{ ...VALUE, channel_session_id: "canal-excluido" }} onChange={() => {}} />,
    );
    const seletor = screen.getByLabelText(SELETOR);
    expect(seletor).toBeInTheDocument();
    expect(seletor).toHaveTextContent("Número removido");
  });

  /**
   * O MESMO tratamento, agora para a etiqueta.
   *
   * O canal já tinha: filtro apontando para algo fora da lista mantinha o seletor
   * e nomeava o removido. A etiqueta não tinha — o seletor inteiro sumia com o
   * filtro AINDA APLICADO, e a lista ficava num subconjunto, às vezes vazio, sem
   * nada na tela dizendo que havia filtro nem como tirá-lo.
   */
  it("etiqueta fora do vocabulário: o seletor FICA e oferece a etiqueta órfã", () => {
    setOrg("manager", "all");
    tagsRef.current = [];
    render(
      <InboxFilters value={{ ...VALUE, tag: "etiqueta-orfa" }} onChange={() => {}} />,
    );
    // ⚠️ `getByLabelText` continua valendo (#1274): o seletor deixou de ser um
    // `Select` (que era `role="combobox"`) e virou um botão de menu, mas o RÓTULO
    // ACESSÍVEL é o mesmo — e é por ele que se procura o controle, e por ele que
    // o dicionário de tradução o indexa.
    const seletor = screen.getByLabelText("Filtrar por tag");
    expect(seletor).toBeInTheDocument();
    expect(seletor).toHaveTextContent("etiqueta-orfa");
  });

  /**
   * O filtro da lista casa a caixa da CONVERSA ou a do CONTATO; o seletor tem
   * de oferecer as duas. Cada caso abaixo vigia um lado: ler só a conversa
   * esconde o marcador do contato (o relato do #1206), e ler só o contato
   * esconde o que o atendente ou a IA marcou na conversa.
   */
  it("marcador que só existe no CONTATO faz o seletor aparecer", () => {
    setOrg("manager", "all");
    tagsDoContatoRef.current = ["vip"];
    render(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(screen.getByLabelText("Filtrar por tag")).toBeInTheDocument();
  });

  it("marcador que só existe na CONVERSA faz o seletor aparecer", () => {
    setOrg("manager", "all");
    tagsRef.current = ["reclamacao"];
    render(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(screen.getByLabelText("Filtrar por tag")).toBeInTheDocument();
  });

  it("CONTROLE: sem vocabulário e SEM filtro, o seletor de tag não aparece", () => {
    // Sem este caso, mostrar o seletor SEMPRE passaria no de cima — e a barra
    // ganharia um controle vazio em toda instalação que nunca usou etiqueta.
    setOrg("manager", "all");
    tagsRef.current = [];
    render(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(screen.queryByLabelText("Filtrar por tag")).not.toBeInTheDocument();
  });

  it("filtro que casa com a lista: nada de 'Número removido'", () => {
    setOrg("manager", "all");
    canaisRef.current = [canal(), canal({ id: "canal-2", display_name: "Suporte" })];
    render(<InboxFilters value={{ ...VALUE, channel_session_id: "canal-2" }} onChange={() => {}} />);
    const seletor = screen.getByLabelText(SELETOR);
    expect(seletor).toHaveTextContent("Suporte");
    expect(seletor).not.toHaveTextContent("Número removido");
  });

  /**
   * Listagem que ainda não chegou (ou que falhou) é `undefined`, não lista vazia.
   * Chamar de "removido" um número que talvez esteja lá é a mesma família de
   * mentira que a tela de conexões cometia ao renderizar "primeira instalação"
   * quando a listagem falhava.
   */
  it("listagem ainda carregando: não afirma que o número foi removido", () => {
    setOrg("manager", "all");
    canaisRef.current = undefined;
    render(
      <InboxFilters value={{ ...VALUE, channel_session_id: "canal-1" }} onChange={() => {}} />,
    );
    expect(screen.queryByText("Número removido")).not.toBeInTheDocument();
  });
});
