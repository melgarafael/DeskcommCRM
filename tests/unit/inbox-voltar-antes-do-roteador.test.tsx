import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InboxLayout } from "@/components/inbox/InboxLayout";

/**
 * VOLTAR LOGO DEPOIS DE ABRIR NÃO PODE PRENDER A CONVERSA NA TELA.
 *
 * Abrir pela lista faz `pushState` e troca a seleção na hora; o
 * `useSearchParams` do Next só alcança a URL nova numa TRANSIÇÃO. Se a pessoa
 * volta (gesto do sistema ou "‹ Conversas") antes disso, o ouvinte de
 * `popstate` comparava o destino (sem `id`) com a marca do último `id` visto na
 * URL — que, sem ninguém ter gravado a abertura, ainda era `null` — e saía sem
 * fechar. Como o `idNaUrl` do roteador nunca mudou, nada mais fechava: a
 * conversa ficava aberta com a URL da lista. É o e2e `atender-pelo-celular`
 * A-3/A-5 reprovando com a linha "hidden" e `aria-current="true"`.
 *
 * O dublê do roteador aqui é CONGELADO: `useSearchParams` devolve a URL de
 * antes da abertura do começo ao fim, que é o caso em que o Next não alcançou.
 */
const { orgId, id, get, lista, urlDoRoteador } = vi.hoisted(() => ({
  orgId: "00000000-0000-4000-8000-000000000470",
  id: "00000000-0000-4000-8000-000000000471",
  get: vi.fn<(url: string) => Promise<unknown>>(),
  lista: { data: { pages: [{ data: [] as unknown[], consultaIniciadaEm: 0 }], pageParams: [undefined] } },
  urlDoRoteador: { search: "?filter=all" },
}));

const linha = {
  id,
  organization_id: orgId,
  contact_id: id,
  status: "open",
  tags: [],
  unread_count_for_assignee: 0,
  contacts: { id, display_name: "Cliente da lista", name: "Cliente da lista", tags: [] },
};

vi.mock("@/lib/api/client", () => ({ apiClient: { get, post: vi.fn(async () => ({ data: {} })) } }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "subscribed", ultimaEntrega: { current: null } }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(urlDoRoteador.search),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "atendente", role: "admin" }, activeOrg: { orgId } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useConversationsRealtime", () => ({
  useConversationsRealtime: () => lista,
  useContatosDaBusca: () => ({ data: undefined, isPending: false, hasNextPage: false }),
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: vi.fn() }));
vi.mock("@/components/inbox/ConversationList", () => ({
  ConversationList: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <button onClick={() => onSelect(id)}>Abrir Cliente da lista</button>
  ),
}));
vi.mock("@/components/inbox/ConversationHeader", () => ({
  ConversationHeader: () => <h2>Cliente da lista</h2>,
}));
vi.mock("@/components/inbox/ChatThread", () => ({ ChatThread: () => null }));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/inbox/CRMSidePanel", () => ({ CRMSidePanel: () => null }));
vi.mock("@/components/inbox/InboxFilters", () => ({ InboxFilters: () => null }));
vi.mock("@/components/inbox/PainelIniciarConversa", () => ({ BotaoIniciarConversa: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));
vi.mock("@/components/inbox/NumeroForaDoAr", () => ({ NumeroForaDoAr: () => null }));

let qc: QueryClient;

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  lista.data.pages[0]!.data = [linha];
  get.mockImplementation(async (url) => {
    if (url === `/api/v1/conversations/${id}`) return { data: linha };
    if (url === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
    return { data: [] };
  });
  window.history.replaceState(null, "", "/app/inbox?filter=all");
  urlDoRoteador.search = "?filter=all";
});

afterEach(() => {
  cleanup();
  qc.clear();
});

describe("voltar antes de o roteador alcançar a abertura", () => {
  it.each([
    ["gesto do sistema", () => window.history.back()],
    ["botão ‹ Conversas", () => fireEvent.click(screen.getByRole("button", { name: /Conversas/ }))],
  ])("fecha a conversa aberta pela lista (%s)", async (_nome, voltar) => {
    render(<QueryClientProvider client={qc}><InboxLayout /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Abrir Cliente da lista" }));
    expect(await screen.findByRole("heading", { name: "Cliente da lista" })).toBeVisible();
    expect(window.location.search).toContain(`id=${id}`);
    // O roteador não alcançou: para ele, a URL ainda é a da lista.
    expect(urlDoRoteador.search).not.toContain("id=");

    await act(async () => {
      voltar();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(window.location.search).not.toContain("id=");
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Cliente da lista" })).toBeNull());
  });
});
