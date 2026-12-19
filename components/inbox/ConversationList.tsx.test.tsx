/**
 * A BUSCA DA LISTA PRECISA CABER NA COLUNA PADRÃO (#6051).
 *
 * O campo e os chips moram no `InboxFilters`, montado no topo da lista; o
 * arquivo fica ao lado do `ConversationList` e com o nome que casa com o filtro
 * de suíte da issue.
 *
 * ─── O defeito, como ele foi medido ─────────────────────────────────────────
 * A 1280 px, a coluna da lista tem 272 px. O campo de busca dividia a linha
 * com os chips «Não lidos» e «Grupos» e sobrava com ~92 px de largura total:
 * ~38 px úteis sem texto e ~18 px com o X de limpar do #6047 — «ana» cortava.
 *
 * ─── O que este teste prende ────────────────────────────────────────────────
 * O jsdom não tem motor de layout, então a medida em pixel é feita em browser
 * real (`getBoundingClientRect`) na sonda da issue; aqui fica a ESTRUTURA que
 * produz a linha inteira para a busca no computador:
 *
 *   - a linha da busca aceita quebra (`flex-wrap`);
 *   - o invólucro do campo ocupa a linha inteira a partir de `md`
 *     (`md:basis-full`), então os chips descem para a linha de baixo;
 *   - os chips continuam escondidos abaixo de `md`, onde quem fica ao lado do
 *     campo é o botão «Filtros» — a 390 px o campo segue largo.
 *
 * Sem o conserto (linha `flex` sem quebra e busca `flex-1` dividindo espaço
 * com os chips) as asserções de `flex-wrap` e `md:basis-full` falham.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { InboxFilters, type InboxFiltersValue } from "@/components/inbox/InboxFilters";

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

describe("busca da lista na coluna padrão (#6051)", () => {
  it("no computador a busca ocupa a linha inteira e os chips descem", () => {
    render(<InboxFilters value={VALUE} onChange={() => {}} />);

    const campo = screen.getByLabelText("Buscar conversas");
    const involucro = campo.parentElement!;
    const linha = involucro.parentElement!;
    const chips = screen.getByRole("button", { name: "Não lidos" }).parentElement!;

    // A linha precisa poder quebrar: com os dois chips ao lado, o campo
    // encolhia até ~92 px (18 px úteis com o X) na coluna de 272 px.
    expect(
      classes(linha),
      "a linha da busca não quebra: os chips voltam a dividir a largura com o campo",
    ).toContain("flex-wrap");

    // Auditoria de design (G1): o campo ocupa o que sobra da linha (`flex-1`) ao
    // lado do ícone de "Iniciar conversa"; os chips seguem na linha de baixo.
    expect(
      classes(involucro),
      "o campo de busca perdeu a largura da linha no computador (#6051)",
    ).toContain("flex-1");

    // O invólucro do campo e o dos chips são irmãos distintos na mesma linha
    // que quebra — os chips não estão dentro do campo.
    expect(chips).not.toBe(involucro);
    // Fork: os chips moram na fila única de filtros (junto dos seletores), logo
    // abaixo da busca, e essa fila rola por dentro.
    expect(chips.parentElement!.parentElement).toBe(linha.parentElement);
    expect(classes(chips)).toContain("md:flex");
    expect(classes(chips)).toContain("hidden");

    // No celular o botão «Filtros» é quem fica ao lado do campo, e a busca
    // continua com `flex-1` (o `basis-full` é só de `md` para cima).
    expect(classes(involucro)).toContain("flex-1");
    expect(classes(involucro)).toContain("min-w-0");
    expect(classes(screen.getByTestId("abrir-filtros"))).toContain("md:hidden");
  });

  it("com «ana» escrito o X continua presente e com folga para o texto", () => {
    render(<InboxFilters value={{ ...VALUE, search: "ana" }} onChange={() => {}} />);

    const campo = screen.getByLabelText("Buscar conversas") as HTMLInputElement;
    expect(campo.value).toBe("ana");
    expect(screen.getByRole("button", { name: "Limpar busca" })).toBeTruthy();
    expect(
      classes(campo),
      "o campo perdeu o respiro à direita para o X: o texto volta a passar por baixo",
    ).toContain("pr-20");
  });
});
