import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A BUSCA DA INBOX EM DOIS BLOCOS (#6569).
 *
 * Buscar "Mariana" trazia, numa lista só ordenada pela última mensagem, a
 * conversa de um grupo em que alguém CITOU o nome acima da conversa da própria
 * Mariana. Agora a tela pede duas respostas: `busca_em=contato` (nome ou
 * telefone), desenhada primeiro sob "Contatos", e `busca_em=mensagem` (texto),
 * sob "Mensagens".
 *
 * Hooks REAIS e tela REAL; só a rede é dublê, e responde pelo `busca_em` da URL.
 * Assim este arquivo prova também que o hook serializa o parâmetro.
 */

vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "SUBSCRIBED", ultimaEntrega: { current: null } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({ useChannelSessions: () => ({ data: [] }) }));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({ useAutomaticoAtivo: () => ({ data: false }) }));
vi.mock("@/components/inbox/ConversationListItem", () => ({
  ConversationListItem: ({ conversation }: { conversation: { id: string } }) => (
    <div data-testid="linha">{conversation.id}</div>
  ),
}));
vi.mock("@/hooks/inbox/useMarcarComoExemplo", () => ({
  useMarcarComoExemplo: () => ({ alternar: () => undefined, salvando: false }),
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: () => undefined }));

const { useConversationsRealtime, useContatosDaBusca } = await import(
  "@/hooks/inbox/useConversationsRealtime"
);
const { ConversationList } = await import("@/components/inbox/ConversationList");

const BUSCA = { status: "open" as const, search: "mariana", busca_em: "mensagem" as const };

function Inbox() {
  const lista = useConversationsRealtime(BUSCA, "org-1");
  const contatos = useContatosDaBusca(BUSCA, true);
  return (
    <ConversationList
      listQuery={lista}
      contatosDaBusca={contatos}
      filters={BUSCA}
      selectedId={null}
      onSelect={() => undefined}
    />
  );
}

function pagina(ids: string[]): Response {
  return new Response(
    JSON.stringify({
      data: ids.map((id, i) => ({ id, status: "open", last_message_at: `2026-12-1${i}T10:00:00Z` })),
      meta: { has_more: false },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

let respostas: { contato: string[]; mensagem: string[] };
let urls: string[];

beforeEach(() => {
  urls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (entrada: RequestInfo | URL) => {
      const url = String(entrada);
      urls.push(url);
      const onde = new URL(url, "http://x").searchParams.get("busca_em");
      return pagina(onde === "contato" ? respostas.contato : respostas.mensagem);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Inbox />
    </QueryClientProvider>,
  );
}

describe("a busca mostra o contato primeiro", () => {
  it("o bloco Contatos vem antes do bloco Mensagens, cada um com o que lhe cabe", async () => {
    respostas = { contato: ["conversa-da-mariana"], mensagem: ["grupo-que-cita", "outro-cliente"] };
    montar();
    await waitFor(() => expect(screen.getAllByTestId("linha")).toHaveLength(3));

    // A ORDEM na tela: cabeçalho de contatos, a conversa dela, cabeçalho de
    // mensagens, e só então quem citou o nome.
    const ordem = Array.from(
      document.querySelectorAll('[data-testid="linha"],[data-testid^="busca-bloco-"]'),
    ).map((n) => n.getAttribute("data-testid") === "linha" ? n.textContent : n.getAttribute("data-testid"));
    expect(ordem).toEqual([
      "busca-bloco-contatos",
      "conversa-da-mariana",
      "busca-bloco-mensagens",
      "grupo-que-cita",
      "outro-cliente",
    ]);
    // Sabotagem: desenhar `mensagens` antes de `contatos` em ConversationList
    // põe "grupo-que-cita" em primeiro e este `toEqual` fica vermelho.

    // As duas consultas saíram, cada uma com o seu `busca_em`.
    expect(urls.some((u) => u.includes("busca_em=contato"))).toBe(true);
    expect(urls.some((u) => u.includes("busca_em=mensagem"))).toBe(true);
  });

  it("a conversa que chegou nas duas respostas aparece uma vez só, no bloco de contatos", async () => {
    respostas = { contato: ["conversa-da-mariana"], mensagem: ["conversa-da-mariana", "grupo-que-cita"] };
    montar();
    await waitFor(() => expect(screen.getAllByTestId("linha")).toHaveLength(2));
    expect(screen.getAllByTestId("linha").map((n) => n.textContent)).toEqual([
      "conversa-da-mariana",
      "grupo-que-cita",
    ]);
  });

  it("sem contato casado, não há cabeçalho: a lista é a de mensagens", async () => {
    respostas = { contato: [], mensagem: ["grupo-que-cita"] };
    montar();
    await waitFor(() => expect(screen.getAllByTestId("linha")).toHaveLength(1));
    expect(screen.queryByTestId("busca-bloco-contatos")).toBeNull();
    expect(screen.queryByTestId("busca-bloco-mensagens")).toBeNull();
  });

  it("só contato casado: o cabeçalho Contatos aparece e o de Mensagens não", async () => {
    respostas = { contato: ["conversa-da-mariana"], mensagem: [] };
    montar();
    await waitFor(() => expect(screen.getAllByTestId("linha")).toHaveLength(1));
    expect(screen.getByTestId("busca-bloco-contatos")).toBeTruthy();
    expect(screen.queryByTestId("busca-bloco-mensagens")).toBeNull();
  });
});
