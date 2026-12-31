import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@/lib/types/messaging";

/**
 * #6156 — A LINHA DE TEXTO SEM CORPO NÃO CHEGA AO BALÃO (e a citada, sim).
 *
 * O parecer na issue foi explícito: a linha vazia não pode sumir com
 * `return null` DENTRO do balão, porque o fio acha a mensagem pelo
 * `data-message-id` do balão — o "ir até a citada" e a âncora de recuperação
 * procuram o nó no DOM. Sumindo por dentro, o clique de quem a citou caía em
 * "A mensagem original não está mais na conversa" e a reação ficava sem lugar.
 *
 * Este arquivo mede a MONTAGEM do fio: quais mensagens chegam a virar balão.
 * `MessageBubble` é dublado para registrar os ids — o que ele desenha é assunto
 * de `MessageBubble.midia-sem-arquivo.test.tsx`.
 */

const estado = vi.hoisted(() => ({
  mensagens: [] as unknown[],
  carregando: false,
}));

vi.mock("@/hooks/inbox/useMessagesRealtime", () => ({
  useMessagesRealtime: () => ({
    data: estado.carregando ? undefined : { pages: [{ data: estado.mensagens }] },
    isLoading: estado.carregando,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/inbox/useConversationNotes", () => ({ useConversationNotes: () => [] }));
vi.mock("@/hooks/inbox/usePassagensDaConversa", () => ({ usePassagensDaConversa: () => [] }));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useDeleteNote", () => ({ useDeleteNote: () => ({ mutate: vi.fn() }) }));
vi.mock("@/hooks/ai/useDebugToggle", () => ({ useDebugToggle: () => ({ enabled: false }) }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  useActiveOrg: () => ({ role: "agent" }),
  useUser: () => ({ id: "u-1" }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => undefined }));
vi.mock("@/components/inbox/MessageBubble", () => ({
  MessageBubble: ({ message }: { message: Message }) => (
    <div data-testid="balao" data-id={message.id} />
  ),
}));
vi.mock("@/components/inbox/NoteCard", () => ({ NoteCard: () => null }));
vi.mock("@/components/inbox/PassagemCard", () => ({ PassagemCard: () => null }));

import { ChatThread } from "@/components/inbox/ChatThread";

function linha(over: Partial<Message> = {}): Message {
  return {
    id: "m1",
    organization_id: "o1",
    conversation_id: "c1",
    channel_session_id: "s1",
    contact_id: "ct1",
    external_id: null,
    type: "text",
    direction: "inbound",
    status: "delivered",
    ack: null,
    error_code: null,
    error_message: null,
    body: "oi",
    media_url: null,
    media_mime: null,
    media_size_bytes: null,
    media_storage_path: null,
    sent_via: null,
    sent_by_user_id: null,
    sent_at: "2026-12-13T12:00:00.000Z",
    delivered_at: null,
    read_at: null,
    metadata: null,
    edited_at: null,
    revoked_at: null,
    reply_to_message_id: null,
    created_at: "2026-12-13T12:00:00.000Z",
    ...over,
  } as Message;
}

let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>{children}</QueryClientProvider>
);

/** Os ids que VIRARAM balão, na ordem do fio. */
const baloes = () =>
  screen.queryAllByTestId("balao").map((el) => el.getAttribute("data-id"));

function montar(ancoraDaRecuperacao?: { id: string; deslocamento: number; paginas: number }) {
  return render(
    <ChatThread
      conversationId="c1"
      ancoraDaRecuperacao={ancoraDaRecuperacao ?? null}
    />,
    { wrapper },
  );
}

describe("ChatThread: texto sem corpo não vira balão", () => {
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => {
    qc = new QueryClient();
    estado.carregando = false;
    // O fio rola até o fim no `useThreadAutoScroll`; jsdom não tem o método.
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = original;
  });

  it("a linha vazia que ninguém aponta não chega ao balão; as com conteúdo chegam", () => {
    estado.mensagens = [
      linha({ id: "m1", body: "" }),
      linha({ id: "m2", body: "chegou hoje" }),
      linha({ id: "m3", body: "   \n  " }),
    ];
    montar();
    expect(baloes()).toEqual(["m2"]);
  });

  it("a linha vazia CITADA continua no fio — o clique da citação precisa achá-la", () => {
    estado.mensagens = [
      linha({ id: "m1", body: "" }),
      linha({ id: "m2", body: "respondendo aquilo", reply_to_message_id: "m1" }),
    ];
    montar();
    expect(baloes()).toEqual(["m1", "m2"]);
  });

  it("a linha vazia com REAÇÃO continua no fio — a marca precisa de alvo", () => {
    estado.mensagens = [
      linha({ id: "m1", body: "" }),
      linha({
        id: "r1",
        type: "reaction",
        reply_to_message_id: "m1",
        metadata: { reaction: { emoji: "👍", author: "ct1" } },
      }),
    ];
    montar();
    expect(baloes()).toEqual(["m1"]);
  });

  it("a ÂNCORA de recuperação continua no fio — a rolagem está voltando a ela", () => {
    estado.mensagens = [
      linha({ id: "m1", body: "chegou hoje" }),
      linha({ id: "m2", body: "" }),
    ];
    montar({ id: "m2", deslocamento: 40, paginas: 1 });
    expect(baloes()).toEqual(["m1", "m2"]);
  });
});
