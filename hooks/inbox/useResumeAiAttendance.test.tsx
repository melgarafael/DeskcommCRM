/**
 * A DEVOLUÇÃO CONFIRMADA TEM DE APAGAR O BOTÃO NA HORA (#6525).
 *
 * ─── O defeito ─────────────────────────────────────────────────────────────
 * O `onSuccess` de `useResumeAiAttendance` só invalidava três chaves. Numa
 * conversa cujo cache ainda não tinha a resposta nova, o botão "Devolver ao
 * automático" continuava no cabeçalho até uma busca posterior terminar — medido
 * em ~20 s numa devolução real, com o POST já em 200 e o banco já devolvido.
 *
 * A corrida é a do `invalidateQueries`: quando a busca em voo ainda NÃO tem
 * dado (`data === undefined`), o `query.fetch` do React Query NÃO a cancela e
 * reaproveita a requisição antiga (lida antes do commit). O refetch se pendura
 * nela, e a resposta velha é o que entra no cache. Só depois de uma recarga
 * (realtime, foco, polling) o cache aprende a devolução.
 *
 * ─── O que este teste prende ──────────────────────────────────────────────
 * Uma busca da conversa está em voo antes do clique; o POST confirma
 * `reactivated: true`; o botão tem de sumir SEM esperar essa busca nem o
 * refetch. Depois, a resposta velha que chega atrasada não pode ressuscitar a
 * trava (`force_human`/`bot_silenced_until`) por cima do cache confirmado.
 * As três invalidações continuam sendo disparadas.
 *
 * No head sem conserto este teste reprova: a lista em cache segue com a trava e
 * o botão continua na tela.
 */
import * as React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { comandoDaConversa } from "@/lib/inbox/comando-da-conversa";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { useConversation } from "@/hooks/inbox/useConversation";
import { useResumeAiAttendance } from "./useResumeAiAttendance";

const { get, post, showApiError } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  showApiError: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
  },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({
  showApiError: (...args: unknown[]) => showApiError(...args),
}));

interface PromessaAdiada<T> {
  promise: Promise<T>;
  resolver: (valor: T) => void;
}

function adiar<T>(): PromessaAdiada<T> {
  let resolver!: (valor: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolver = resolve;
  });
  return { promise, resolver };
}

const CHAVE_DA_LISTA = ["conversations", { comando: ["aguardando", "automatico"] }] as const;

interface PaginaDaLista {
  data: ConversationWithContact[];
  meta?: { cursor?: string | null; has_more?: boolean };
}

interface ListaEmCache {
  pages: PaginaDaLista[];
  pageParams: unknown[];
}

/** O estado medido no corpo da issue: conversa com a equipe, pausa persistente. */
function conversaComATrava(): ConversationWithContact {
  return {
    id: "conv-1",
    organization_id: "org-1",
    contact_id: "contato-1",
    channel_session_id: "sess-1",
    channel: "whatsapp",
    status: "open",
    status_changed_at: "2026-12-17T12:00:00.000Z",
    assigned_to_user_id: "u1",
    assigned_to_user_name: "Ana",
    assignee_kind: "user",
    assigned_at: "2026-12-17T12:00:00.000Z",
    last_inbound_at: "2026-12-17T12:01:00.000Z",
    last_outbound_at: null,
    last_message_at: "2026-12-17T12:01:00.000Z",
    last_message_preview: "áudio",
    unread_count_for_assignee: 2,
    is_group: false,
    group_chat_id: null,
    tags: [],
    metadata: {},
    snooze_until: null,
    bot_silenced_until: "infinity",
    last_handoff_at: "2026-12-17T12:00:00.000Z",
    last_handoff_reason: "manual",
    contacts: {
      id: "contato-1",
      display_name: "Fulana",
      name: null,
      phone_number: "5511999",
      tags: [],
      is_blocked: false,
      force_human: true,
    },
    channel_sessions: null,
    created_at: "2026-12-17T12:00:00.000Z",
    updated_at: "2026-12-17T12:00:00.000Z",
  } as unknown as ConversationWithContact;
}

/**
 * O cabeçalho em miniatura: o MESMO hook da ação e a MESMA pergunta de
 * `podeDevolver` (`comandoDaConversa(...).travaVigente`), alimentado pelo cache.
 * A linha da lista é o fallback — como no `InboxLayout`, que mostra `inList`
 * enquanto a busca única não responde.
 */
function AcoesDaConversa({ conversa }: { conversa: ConversationWithContact }) {
  const retomar = useResumeAiAttendance();
  const { travaVigente } = comandoDaConversa({
    status: conversa.status,
    assigned_to_user_id: conversa.assigned_to_user_id,
    assigned_to_user_name: conversa.assigned_to_user_name ?? null,
    assignee_kind: conversa.assignee_kind ?? null,
    bot_silenced_until: conversa.bot_silenced_until ?? null,
    last_handoff_reason: conversa.last_handoff_reason ?? null,
    force_human: conversa.contacts?.force_human ?? null,
    is_blocked: conversa.contacts?.is_blocked ?? null,
    is_group: conversa.is_group ?? false,
  });

  if (!travaVigente) return <span data-testid="devolucao-sumiu">Automático atendendo</span>;

  return (
    <button
      type="button"
      data-testid="devolver-ao-automatico"
      disabled={retomar.isPending}
      onClick={() => retomar.mutate({ conversation_id: conversa.id })}
    >
      {retomar.isPending ? "Devolvendo..." : "Devolver ao automático"}
    </button>
  );
}

function Cenario({ id }: { id: string }) {
  // Busca única em voo (mesma chave e queryFn de `useConversation`).
  const { data: daBusca } = useConversation(id, true);
  // A lista em cache, observada só para refletir o `setQueriesData` sem rede.
  const { data: listas } = useQuery<ListaEmCache>({
    queryKey: CHAVE_DA_LISTA,
    queryFn: () => Promise.resolve({ pages: [], pageParams: [] }),
    enabled: false,
  });
  const daLista = listas?.pages.flatMap((pagina) => pagina.data).find((c) => c.id === id) ?? null;
  const conversa = daBusca ?? daLista;
  if (!conversa) return null;
  return <AcoesDaConversa conversa={conversa} />;
}

const confirmacao = {
  data: {
    reactivated: true,
    continuidade: {
      houve_atendimento_humano: true,
      resumo: "áudios",
      decisoes: 0,
      notas: 0,
    },
  },
};

describe("useResumeAiAttendance — #6525", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    showApiError.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("devolução confirmada atualiza o cache e apaga o botão sem esperar a busca em voo", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const travada = conversaComATrava();
    qc.setQueryData<ListaEmCache>(CHAVE_DA_LISTA, {
      pages: [{ data: [travada] }],
      pageParams: [null],
    });

    // A busca iniciada ANTES do POST: numa conexão lenta, a resposta sai do
    // servidor antes do commit e chega depois — é a leitura velha a neutralizar.
    const buscaEmVoo = adiar<{ data: ConversationWithContact }>();
    const refetchEmVoo = adiar<{ data: ConversationWithContact }>();
    get.mockReturnValueOnce(buscaEmVoo.promise).mockReturnValue(refetchEmVoo.promise);
    post.mockResolvedValueOnce(confirmacao);
    const invalidar = vi.spyOn(qc, "invalidateQueries");

    render(
      <QueryClientProvider client={qc}>
        <Cenario id="conv-1" />
      </QueryClientProvider>,
    );

    const botao = await screen.findByTestId("devolver-ao-automatico");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));

    fireEvent.click(botao);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/conversations/conv-1/reactivate-bot", {}),
    );

    // O botão some SEM a busca em voo terminar (nem o refetch que a invalidação
    // dispara): o estado confirmado já está no cache.
    await waitFor(() => expect(screen.queryByTestId("devolver-ao-automatico")).toBeNull(), {
      timeout: 2000,
    });
    expect(screen.getByTestId("devolucao-sumiu")).toBeTruthy();

    const linhaAtualizada = qc
      .getQueryData<ListaEmCache>(CHAVE_DA_LISTA)
      ?.pages.flatMap((pagina) => pagina.data)
      .find((c) => c.id === "conv-1");
    expect(linhaAtualizada).toMatchObject({
      status: "ai_handling",
      bot_silenced_until: null,
      assigned_to_user_id: null,
      assigned_to_user_name: null,
      assigned_at: null,
      assignee_kind: "ai",
      last_handoff_at: null,
      last_handoff_reason: null,
      contacts: { force_human: false },
    });

    // As três invalidações continuam sendo feitas (reconciliação com o servidor).
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversations"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversation", "conv-1"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversation-counts"] });

    // A resposta VELHA da busca que já estava em voo chega depois da confirmação
    // e não pode ressuscitar a trava na tela.
    await act(async () => {
      buscaEmVoo.resolver({ data: travada });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.queryByTestId("devolver-ao-automatico")).toBeNull());
    expect(
      qc.getQueryData<ConversationWithContact>(["conversation", "conv-1"])?.bot_silenced_until ?? null,
    ).not.toBe("infinity");
  });

  it("resposta reactivated: false não finge devolução no cache", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const travada = conversaComATrava();
    qc.setQueryData<ListaEmCache>(CHAVE_DA_LISTA, {
      pages: [{ data: [travada] }],
      pageParams: [null],
    });

    const buscaEmVoo = adiar<{ data: ConversationWithContact }>();
    const refetchEmVoo = adiar<{ data: ConversationWithContact }>();
    get.mockReturnValueOnce(buscaEmVoo.promise).mockReturnValue(refetchEmVoo.promise);
    post.mockResolvedValueOnce({
      data: {
        reactivated: false,
        continuidade: {
          houve_atendimento_humano: true,
          resumo: "áudios",
          decisoes: 0,
          notas: 0,
        },
      },
    });

    render(
      <QueryClientProvider client={qc}>
        <Cenario id="conv-1" />
      </QueryClientProvider>,
    );

    const botao = await screen.findByTestId("devolver-ao-automatico");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    fireEvent.click(botao);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/conversations/conv-1/reactivate-bot", {}),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const daLista = qc
      .getQueryData<ListaEmCache>(CHAVE_DA_LISTA)
      ?.pages.flatMap((pagina) => pagina.data)
      .find((c) => c.id === "conv-1");
    expect(daLista?.bot_silenced_until).toBe("infinity");
    expect(daLista?.contacts?.force_human).toBe(true);
    expect(screen.getByTestId("devolver-ao-automatico")).toBeTruthy();
  });
});
