/**
 * A BUSCA DA LISTA PRECISA CABER NA COLUNA PADRÃO (#6051) — E O TOPO NÃO PODE
 * COMER A LISTA (auditoria de design, G1/G2).
 *
 * O campo e os chips moram no `InboxFilters`, montado no topo da lista; o
 * arquivo fica ao lado do `ConversationList` e com o nome que casa com o filtro
 * de suíte da issue.
 *
 * ─── O defeito, como ele foi medido ─────────────────────────────────────────
 * A 1280 px, a coluna da lista tem 272 px. O campo de busca dividia a linha
 * com os chips «Não lidos» e «Grupos» e sobrava com ~92 px de largura total:
 * ~38 px úteis sem texto e ~18 px com o X de limpar do #6047 — «ana» cortava.
 * O #6051 resolveu com `md:basis-full`: o campo pedia a linha inteira e os
 * chips desciam. O campo voltou a ser largo, mas o topo ganhou uma faixa a mais.
 *
 * A auditoria de design (G1/G2) fecha o problema por outro lado: o campo
 * divide a linha só com o que É da linha (`acaoDaBusca` no computador,
 * «Filtros» no celular) e os chips + os seletores foram para a linha de
 * filtros abaixo das abas (com o painel «Filtros · N»). `md:basis-full` sai; o campo volta a ter ~200 px sem
 * empilhar nada.
 *
 * ─── O que este teste prende ────────────────────────────────────────────────
 * O jsdom não tem motor de layout, então a medida em pixel é feita em browser
 * real (`getBoundingClientRect`) na sonda da issue; aqui fica a ESTRUTURA:
 *
 *   - a linha da busca aceita quebra (`flex-wrap`);
 *   - o invólucro do campo NÃO pede mais a linha inteira (`md:basis-full`
 *     sumiu) e segue com `flex-1` + `min-w-0`;
 *   - os chips não dividem a linha da busca: moram na `linha-de-filtros`,
 *     escondida abaixo de `md` (`hidden md:flex`), que não rola por dentro;
 *   - a busca fica FORA da fila;
 *   - a ação que vem de fora mora ao lado do campo, não dentro dele.
 *
 * Sem o conserto (busca de volta a dividir a linha com os chips, ou chips
 * fora da linha) as asserções de `flex-1`, posição e `linha-de-filtros` falham.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { InboxFilters, type InboxFiltersValue } from "@/components/inbox/InboxFilters";

vi.mock("@/hooks/inbox/useMinhasNaoLidas", () => ({
  useMinhasNaoLidas: () => ({ data: 0 }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
  channelLabel: () => "",
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    activeOrg: { orgId: "org-1", role: "admin", visibility_mode: "all" },
  }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({ data: undefined }),
}));

const VALUE: InboxFiltersValue = { tab: "all", search: "", onlyUnread: false };

afterEach(cleanup);

function classes(el: Element): string[] {
  return el.className.split(/\s+/).filter(Boolean);
}

describe("busca da lista na coluna padrão (#6051), com o topo compacto", () => {
  it("no computador a busca divide a linha e os chips moram na linha de filtros", () => {
    render(<InboxFilters value={VALUE} onChange={() => {}} />);

    const campo = screen.getByLabelText("Buscar conversas");
    const involucro = campo.parentElement!;
    const linha = involucro.parentElement!;
    const chips = screen.getByRole("button", { name: "Não lidos" }).parentElement!;
    const fila = screen.getByTestId("linha-de-filtros");

    // A linha precisa poder quebrar: em 272 px nada cabe ao lado de nada.
    expect(
      classes(linha),
      "a linha da busca não quebra: o campo volta a encolher até ~92 px",
    ).toContain("flex-wrap");

    // `md:basis-full` (a faixa dos chips embaixo, do #6051) saiu: o campo
    // volta a dividir a linha com a ação de fora e com «Filtros».
    expect(
      classes(involucro),
      "o campo de busca voltou a pedir a linha inteira: os chips ganham faixa de volta",
    ).not.toContain("md:basis-full");
    expect(classes(involucro)).toContain("flex-1");
    expect(classes(involucro)).toContain("min-w-0");

    // «Não lidos» mora na linha de filtros, ao lado de «Filtros · N» — os
    // seletores foram para o painel, e nada rola por dentro escondido.
    expect(fila.contains(chips)).toBe(true);
    expect(classes(fila)).toContain("hidden");
    expect(classes(fila)).toContain("md:flex");
    expect(classes(fila)).not.toContain("overflow-x-auto");

    // A busca fica FORA da fila — a fila é só de filtro.
    expect(fila.contains(campo)).toBe(false);

    // No celular quem fica ao lado do campo é o botão «Filtros».
    expect(classes(screen.getByTestId("abrir-filtros"))).toContain("md:hidden");
  });

  it("a ação da linha da busca mora ao lado do campo, e não dentro dele", () => {
    render(
      <InboxFilters
        value={VALUE}
        onChange={() => {}}
        acaoDaBusca={<button type="button" data-testid="acao-da-busca">+</button>}
      />,
    );

    const campo = screen.getByLabelText("Buscar conversas");
    const linha = campo.parentElement!.parentElement!;
    const acao = screen.getByTestId("acao-da-busca");

    expect(acao.parentElement).toBe(linha);
    expect(campo.parentElement!.contains(acao)).toBe(false);
  });

  it("com «ana» escrito o X continua presente e com folga para o texto", () => {
    render(<InboxFilters value={{ ...VALUE, search: "ana" }} onChange={() => {}} />);

    const campo = screen.getByLabelText("Buscar conversas") as HTMLInputElement;
    expect(campo.value).toBe("ana");
    expect(screen.getByRole("button", { name: "Limpar busca" })).toBeTruthy();
    expect(
      classes(campo),
      "o campo perdeu o respiro à direita para o X: o texto volta a passar por baixo",
    ).toContain("pr-9");
  });
});
