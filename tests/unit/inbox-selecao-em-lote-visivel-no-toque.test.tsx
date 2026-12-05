/**
 * A SELEÇÃO EM LOTE DA INBOX NÃO SOME EM TABLET NEM NO MEIO DE UMA SELEÇÃO (#5472).
 *
 * O #5497 escondeu a caixa de cada cartão e a linha "Selecionar todas" até o
 * ponteiro passar por cima. A saída para toque nasceu como `max-md:opacity-100`
 * — só abaixo do `md`. Tablet tem largura de `md` para cima e não tem hover:
 * ali as duas ficavam invisíveis, e a seleção em lote sumia da tela.
 *
 * A saída certa é `pointer-coarse` (sem ponteiro de mouse: celular E tablet),
 * a mesma que o kanban usa (`components/kanban/StageColumn.tsx`). E, como a
 * issue pede ("ou no modo seleção"), com alguma conversa marcada a lista
 * publica `data-selecionando` e TODAS as caixas aparecem.
 *
 * O jsdom não aplica Tailwind, então o teste lê a classe e o atributo — que é
 * exatamente o que o navegador usa para decidir a opacidade.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { conversaDeExemplo } from "@/components/inbox/__fixtures__/conversa";
import type { ConversationsFilters } from "@/hooks/inbox/useConversationsRealtime";

vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({ useAutomaticoAtivo: () => ({ data: false }) }));

const { ConversationList } = await import("@/components/inbox/ConversationList");

const id = conversaDeExemplo.conversation.id;

function montar(selecionados: Set<string>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConversationList
        listQuery={
          {
            data: { pages: [{ data: [conversaDeExemplo.conversation] }] },
            isPending: false,
            isError: false,
            hasNextPage: false,
            isFetchingNextPage: false,
            fetchNextPage: vi.fn(),
            refetch: vi.fn(),
          } as never
        }
        filters={{} as ConversationsFilters}
        selectedId={null}
        onSelect={() => undefined}
        selecionados={selecionados}
        onAlternarSelecao={() => undefined}
        onSelecionarTodosVisiveis={() => undefined}
      />
    </QueryClientProvider>,
  );
  const caixa = screen.getByTestId(`selecao-em-lote-${id}`);
  const cabecalho = screen.getByTestId("selecionar-todas-visiveis").parentElement!;
  const lista = caixa.closest(".group\\/lista") as HTMLElement;
  return { caixa, cabecalho, lista };
}

afterEach(() => cleanup());

describe("seleção em lote da Inbox à vista onde não há hover (#5472)", () => {
  it("caixa e 'Selecionar todas' aparecem sem ponteiro de mouse, em qualquer largura", () => {
    const { caixa, cabecalho } = montar(new Set());
    for (const el of [caixa, cabecalho]) {
      expect(el.className).toContain("pointer-coarse:opacity-100");
      // `max-md:` deixava o tablet (>= md, sem hover) sem a caixa.
      expect(el.className).not.toContain("max-md:opacity-100");
    }
  });

  it("com uma conversa marcada a lista entra em modo seleção e mostra todas as caixas", () => {
    const { caixa, cabecalho, lista } = montar(new Set([id]));
    expect(lista.hasAttribute("data-selecionando")).toBe(true);
    for (const el of [caixa, cabecalho]) {
      expect(el.className).toContain("group-data-[selecionando]/lista:opacity-100");
    }
  });

  it("sem nada marcado a lista não está em modo seleção", () => {
    const { lista } = montar(new Set());
    expect(lista.hasAttribute("data-selecionando")).toBe(false);
  });
});
