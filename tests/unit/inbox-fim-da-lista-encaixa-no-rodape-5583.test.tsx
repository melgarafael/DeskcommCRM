import { readFileSync } from "node:fs";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A RESERVA DO BOTÃO FLUTUANTE MORA DENTRO DA ROLAGEM (#5583).
 *
 * No celular, a coluna da lista carregava `max-md:pb-16` para o último cartão
 * não ficar embaixo do botão "Nova conversa" (#5465). O padding estava no
 * CONTÊINER da coluna, mas quem rola é o `div` interno da `ConversationList`
 * (`flex-1 overflow-y-auto`): os 64px viravam uma faixa fixa entre o fim da
 * lista e a barra de baixo, e nenhum cartão passava por ela.
 *
 * O que este arquivo prende:
 *
 *   - a reserva de 64px (mais a área segura) está no elemento que ROLA (jsdom: a classe no
 *     DOM), junto de `flex-1` — é o mesmo `div` que o `overflow-y-auto`;
 *   - a coluna do `InboxLayout` NÃO tem mais a reserva (leitura do fonte, como
 *     os outros testes de layout do repo) e continua com `md:flex`, para o
 *     desktop não mudar.
 *
 * O jsdom não tem motor de layout: aqui se prova ONDE a classe está, não
 * quantos pixels ela vale. A medida de pixel é feita em browser real, no
 * material da tarefa (ver 复现-最小CSS/ e a sonda local).
 */

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({
  useAutomaticoAtivo: () => ({ data: false }),
}));
vi.mock("@/hooks/inbox/useMarcarComoExemplo", () => ({
  useMarcarComoExemplo: () => ({ alternar: () => undefined, salvando: false }),
}));
vi.mock("@/hooks/inbox/useConversasComMencao", () => ({
  useConversasComMencao: () => new Set<string>(),
}));
vi.mock("@/components/inbox/ConversationListItem", () => ({
  ConversationListItem: () => <div data-testid="linha" />,
}));

const { ConversationList } = await import("@/components/inbox/ConversationList");

const FILTROS = { status: "open" as const };

function listaFalsa() {
  return {
    data: {
      pages: [
        {
          data: [{ id: "c-1" }, { id: "c-2" }, { id: "c-3" }],
          meta: { has_more: false },
        },
      ],
    },
    error: null,
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isError: false,
    isFetchingNextPage: false,
    isPending: false,
    refetch: vi.fn(),
  } as never;
}

afterEach(cleanup);

describe("a reserva do botão flutuante está na área que rola (#5583)", () => {
  it("o div com overflow-y-auto também carrega flex-1 e a reserva do FAB", () => {
    const { container } = render(
      <ConversationList
        listQuery={listaFalsa()}
        filters={FILTROS}
        selectedId={null}
        onSelect={() => undefined}
      />,
    );

    const rolagem = container.querySelector<HTMLElement>(".overflow-y-auto");
    expect(rolagem, "a lista não tem mais um div com overflow-y-auto").not.toBeNull();

    const classes = rolagem!.className.split(/\s+/);
    expect(classes, "o div que rola perdeu o flex-1").toContain("flex-1");
    expect(
      classes,
      "a reserva do botão 'Nova conversa' saiu da área que rola: a faixa fixa do #5583 volta",
    ).toContain("max-md:pb-[calc(4rem_+_env(safe-area-inset-bottom,0px))]");
  });

  it("o contêiner de fora da lista NÃO recebe a reserva (senão ela volta a ser faixa fixa)", () => {
    const { container } = render(
      <ConversationList
        listQuery={listaFalsa()}
        filters={FILTROS}
        selectedId={null}
        onSelect={() => undefined}
      />,
    );

    const raiz = container.firstElementChild as HTMLElement;
    expect(raiz.className, "a raiz da ConversationList ganhou a reserva do FAB").not.toMatch(
      /max-md:pb-/,
    );
  });
});

describe("a coluna do InboxLayout não reserva mais fora da rolagem (#5583)", () => {
  it("o className do ref={listaRef} perdeu a reserva e mantém md:flex", () => {
    const linhas = readFileSync("components/inbox/InboxLayout.tsx", "utf8").split("\n");
    const inicio = linhas.findIndex((l) => l.includes("ref={listaRef}"));
    expect(inicio, "não achei o ref={listaRef} em InboxLayout.tsx").toBeGreaterThan(-1);

    // A classe é a string entre aspas logo depois do `className={cn(`; o
    // comentário acima dela pode citar a classe, então a leitura começa na
    // string, não no bloco inteiro.
    const classe = linhas
      .slice(inicio, inicio + 10)
      .map((l) => l.trim())
      .find((l) => l.startsWith('"'));
    expect(classe, "não achei a string de className da coluna da lista").toBeDefined();

    expect(classe, "a coluna da lista perdeu o md:flex do desktop").toContain("md:flex");
    expect(
      classe,
      "a reserva de 64px voltou para a coluna: ela fica fora da rolagem e vira faixa fixa",
    ).not.toMatch(/max-md:pb-/);
  });
});