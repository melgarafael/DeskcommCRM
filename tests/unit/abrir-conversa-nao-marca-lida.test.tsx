/**
 * 18/12 — ABRIR A CONVERSA NÃO MARCA COMO LIDA.
 *
 * Era o defeito do WhatsApp: a pessoa abria a conversa, se distraía, o inbox
 * zerava o contador sozinho depois de 1,5s em foco (`useMarkAsRead`, EPIC-03
 * S-03.10) e o lead sumia do filtro de não lidas. Agora a conversa só vira lida
 * com a RESPOSTA HUMANA (`tests/unit/inbox-unread-send.test.ts`) ou com o gesto
 * "Marcar como lida" / "Marcar como não lida" — aqui, pelo cabeçalho, de ponta a
 * ponta até a rota (`/mark-read`, `/mark-unread`).
 *
 * O cabeçalho é dublado só no desenho: o botão chama a prop que o `InboxLayout`
 * de verdade passa (`onMarcarLeitura`), e o hook de verdade (`useMarcarLeitura`)
 * é quem fala com a API dublada.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { orgId, id, get, post, lista } = vi.hoisted(() => ({
  orgId: "00000000-0000-4000-8000-000000001812",
  id: "00000000-0000-4000-8000-000000001813",
  post: vi.fn(async (_url: string, _body?: unknown) => ({ data: {} })),
  get: vi.fn<(url: string, opts?: { signal?: AbortSignal }) => Promise<unknown>>(),
  lista: { data: { pages: [{ data: [] as LinhaDaLista[], consultaIniciadaEm: 0 }], pageParams: [undefined] } },
}));

type LinhaDaLista = {
  id: string;
  organization_id: string;
  contact_id: string;
  status: string;
  tags: string[];
  unread_count_for_assignee: number;
  contacts: { id: string; display_name: string; name: string; tags: string[] };
};

function conversa(naoLidas: number): LinhaDaLista {
  return {
    id,
    organization_id: orgId,
    contact_id: id,
    status: "open",
    tags: [],
    unread_count_for_assignee: naoLidas,
    contacts: { id, display_name: "Celular de teste", name: "Celular de teste", tags: [] },
  };
}

vi.mock("@/lib/api/client", () => ({ apiClient: { get, post } }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "subscribed", ultimaEntrega: { current: null } }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "atendente", role: "admin" }, activeOrg: { orgId } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useConversationsRealtime", () => ({ useConversationsRealtime: () => lista }));
vi.mock("@/components/inbox/ConversationList", () => ({
  ConversationList: ({ listQuery, onSelect }: { listQuery: typeof lista; onSelect: (id: string) => void }) =>
    listQuery.data.pages.flatMap((p) => p.data).map((c) => (
      <button key={c.id} onClick={() => onSelect(c.id)}>Abrir {c.contacts.display_name}</button>
    )),
}));
vi.mock("@/components/inbox/ConversationHeader", () => ({
  ConversationHeader: ({
    conversation,
    onMarcarLeitura,
  }: {
    conversation: LinhaDaLista;
    onMarcarLeitura?: (id: string, naoLida: boolean) => void;
  }) => {
    const naoLida = conversation.unread_count_for_assignee > 0;
    return (
      <div>
        <h2>{conversation.contacts.display_name}</h2>
        {onMarcarLeitura && (
          <button onClick={() => onMarcarLeitura(conversation.id, !naoLida)}>
            {naoLida ? "Marcar como lida" : "Marcar como não lida"}
          </button>
        )}
      </div>
    );
  },
}));
vi.mock("@/components/inbox/ChatThread", () => ({ ChatThread: () => <p>Fio da conversa aberta</p> }));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/inbox/CRMSidePanel", () => ({ CRMSidePanel: () => null }));
vi.mock("@/components/inbox/InboxFilters", () => ({ InboxFilters: () => null }));
vi.mock("@/components/inbox/PainelIniciarConversa", () => ({ BotaoIniciarConversa: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));
vi.mock("@/components/inbox/NumeroForaDoAr", () => ({ NumeroForaDoAr: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";

let qc: QueryClient;
let detalheAtual: LinhaDaLista;

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  detalheAtual = conversa(2);
  lista.data.pages[0]!.data = [detalheAtual];
  get.mockReset();
  post.mockClear();
  get.mockImplementation(async (url) => {
    if (url === `/api/v1/conversations/${id}`) return { data: detalheAtual };
    if (url === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
    return { data: [] };
  });
  window.history.replaceState(null, "", "/app/inbox?filter=all");
});

afterEach(() => {
  cleanup();
  qc.clear();
});

function montar() {
  return render(<QueryClientProvider client={qc}><InboxLayout /></QueryClientProvider>);
}

function postsPara(sufixo: string): string[] {
  return post.mock.calls.map(([url]) => String(url)).filter((u) => u.endsWith(sufixo));
}

async function abrir() {
  fireEvent.click(screen.getByRole("button", { name: "Abrir Celular de teste" }));
  await screen.findByRole("heading", { name: "Celular de teste" });
}

describe("abrir a conversa não marca como lida (18/12)", () => {
  it("⭐ abrir e ficar na conversa NÃO dispara leitura", { timeout: 20_000 }, async () => {
    montar();
    await abrir();
    // O antigo `useMarkAsRead` disparava em 1,5s de foco. Esperar 2,5s dá folga
    // para o vermelho aparecer se alguém religar a leitura automática.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2_500));
    });
    expect(postsPara("/mark-read")).toEqual([]);
    expect(postsPara("/mark-unread")).toEqual([]);
  });

  it("⭐ o botão do cabeçalho marca como LIDA", { timeout: 20_000 }, async () => {
    montar();
    await abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Marcar como lida" }));
    await waitFor(() => expect(postsPara("/mark-read")).toEqual([`/api/v1/conversations/${id}/mark-read`]));
  });

  it("⭐ o botão do cabeçalho marca como NÃO LIDA, e a conversa continua aberta", { timeout: 20_000 }, async () => {
    detalheAtual = conversa(0);
    lista.data.pages[0]!.data = [detalheAtual];
    montar();
    await abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Marcar como não lida" }));
    await waitFor(() => expect(postsPara("/mark-unread")).toEqual([`/api/v1/conversations/${id}/mark-unread`]));
    // Antes a conversa aberta era FECHADA ao marcar como não lida (senão a
    // leitura automática a desfazia em 1,5s). Sem leitura automática, ela fica.
    expect(screen.getByRole("heading", { name: "Celular de teste" })).toBeVisible();
  });
});
