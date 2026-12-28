/**
 * A LISTA DE CONVERSAS NÃO TROCA O ESQUELETO PELA RESPOSTA DURANTE A
 * HIDRATAÇÃO (#6512).
 *
 * ─── O defeito ───────────────────────────────────────────────────────────────
 *
 * Numa instalação nova a consulta da lista responde VAZIA quase imediatamente.
 * O HTML do servidor sai com o esqueleto (no servidor não há resposta). Se a
 * resposta chega entre o HTML e a hidratação, o primeiro render do cliente
 * escolhe outro ramo — `EmptyInbox` (ou as linhas) — e o React compara um nó
 * que o HTML não tem: `Minified React error #418`, em toda carga de
 * `/app/inbox`.
 *
 * O remédio é o mesmo do #3736 (`hidratacao-do-badge-das-abas.test.tsx`): o
 * componente lê o estado do cache só DEPOIS de montar (`useDepoisDeMontar`),
 * então o primeiro render do cliente é o esqueleto do servidor por construção —
 * e a resposta aparece na re-renderização seguinte.
 *
 * ─── Por que a resposta chega entre os dois lados ───────────────────────────
 *
 * É o molde dos irmãos: `renderToString` de verdade, a consulta "chega" depois
 * do HTML, e `hydrateRoot` de verdade. A resposta é montada aqui na mão porque
 * é esta a janela do #418 — a mesma que o teste do badge das abas reproduz.
 */
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({
  useAutomaticoAtivo: () => ({ data: false }),
}));
vi.mock("@/hooks/inbox/useMarcarComoExemplo", () => ({
  useMarcarComoExemplo: () => ({ alternar: () => undefined, salvando: false }),
}));
vi.mock("@/components/inbox/ConversationListItem", () => ({
  ConversationListItem: () => null,
}));

import { ConversationList } from "@/components/inbox/ConversationList";
import type { ConversationsFilters } from "@/hooks/inbox/useConversationsRealtime";

type Lista = Parameters<typeof ConversationList>[0]["listQuery"];

const FILTRO = {} as ConversationsFilters;

/** A consulta ANTES de responder: esqueleto no servidor. */
const PENDENTE: Lista = {
  data: undefined,
  error: null,
  isPending: true,
  isError: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
} as unknown as Lista;

/** A resposta que chega na janela da hidratação: instalação nova, zero linhas. */
const VAZIA: Lista = {
  data: { pages: [{ data: [], meta: { has_more: false } }], pageParams: [undefined] },
  error: null,
  isPending: false,
  isError: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
} as unknown as Lista;

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Inbox › a lista de conversas hidrata sem divergir do esqueleto (#6512)", () => {
  it("controle: o HTML do servidor sai com o esqueleto (sem resposta no servidor)", () => {
    const html = renderToString(
      <ConversationList listQuery={PENDENTE} filters={FILTRO} selectedId={null} onSelect={() => {}} />,
    );
    expect(html).toContain("space-y-3");
  });

  it("a resposta vazia chega DURANTE a hidratação: nenhum erro recuperável, e o vazio aparece depois", async () => {
    const html = renderToString(
      <ConversationList listQuery={PENDENTE} filters={FILTRO} selectedId={null} onSelect={() => {}} />,
    );

    // A resposta chega entre o HTML e a hidratação — a janela do #418.
    const erros: unknown[] = [];
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);

    await act(async () => {
      hydrateRoot(
        container,
        <ConversationList listQuery={VAZIA} filters={FILTRO} selectedId={null} onSelect={() => {}} />,
        { onRecoverableError: (erro) => erros.push(erro) },
      );
    });

    expect(erros, "o React teve de recuperar a árvore: o esqueleto virou vazio na hidratação").toEqual([]);
    expect(consoleError.mock.calls.filter((c) => /hydrat/i.test(String(c[0])))).toEqual([]);

    // E o vazio NÃO fica escondido: depois de montar, a resposta está na tela.
    expect(container.textContent).toMatch(/Sem conversas por aqui/i);
  });
});
