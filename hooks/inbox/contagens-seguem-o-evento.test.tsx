/**
 * #4325 (terceira fatia) — a contagem das abas segue o EVENTO, não o relógio.
 *
 * ─── O que estava medido na base ────────────────────────────────────────────
 * `hooks/inbox/useConversationCounts.ts` armava `refetchInterval: 30_000` em
 * toda tela do Inbox, e nada no caminho do Realtime tocava a família
 * `conversation-counts`. Ou seja: o número das abas era REFEITO por tempo —
 * seis `count` sobre a organização inteira a cada 30 s, com o operador parado
 * — e NÃO era refeito quando algo de fato mudava: o evento de `conversations`
 * que move a lista (mensagem, dono, fila, status) deixava o badge esperando o
 * próximo tique, até 30 s depois do fato.
 *
 * ─── A regra que este arquivo vigia ─────────────────────────────────────────
 * Quem atualiza o badge é o evento. O `onChange` do canal da lista (que a
 * instalação já tem assinado, RLS-scoped) passa por
 * `agendarAtualizacaoDasContagens`, agrupado numa janela própria; o relógio do
 * hook encolheu para rede de segurança de 5 min, apenas para o caso de o canal
 * realtime estar morto (`refetchDeSeguranca` cobre a lista, não o badge).
 *
 * Os dois números que importam, ambos medidos com relógio falso e com o MESMO
 * cliente da produção (`makeQueryClient`):
 *  - um evento → a contagem é refeita na janela de 10 s, sem esperar 5 min;
 *  - tela parada, sem evento → 4 minutos não produzem uma requisição (o
 *    polling de 30 s produziria oito).
 *
 * SABOTAGEM: tirar a chamada de `agendarAtualizacaoDasContagens` do `onChange`
 * (`useConversationsRealtime.ts`) deixa o primeiro caso vermelho (1 requisição
 * em vez de 2); voltar o relógio para 30 s deixa o segundo vermelho (9 em vez
 * de 1). Um teste que passa dos dois jeitos não prova nada.
 */
import type { ReactNode } from "react";

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const RESPOSTA_CONTAGENS = {
  data: { fila: 1, unassigned: 1, mine: 2, all: 3, closed: 71, archived: 29 },
};

const h = vi.hoisted(() => ({
  onChange: null as null | ((payload: unknown) => void),
  get: vi.fn(),
}));

vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (cfg: { onChange: (payload: unknown) => void }) => {
    h.onChange = cfg.onChange;
    return { status: "subscribed", ultimaEntrega: { current: null } };
  },
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({
  useRefetchDeSeguranca: () => ({}),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => h.get(url) } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: () => undefined }));

import { useConversationCounts } from "@/hooks/inbox/useConversationCounts";
import { useConversationsRealtime } from "@/hooks/inbox/useConversationsRealtime";
import { makeQueryClient } from "@/lib/query/client";

/** Quantas vezes a rota de contagem foi perguntada (a lista é outra URL). */
const perguntasDeContagem = () =>
  h.get.mock.calls.filter(([u]) => String(u).startsWith("/api/v1/conversations/counts")).length;

function montar() {
  const queryClient = makeQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  renderHook(
    () => {
      useConversationsRealtime({}, ORG);
      useConversationCounts(ORG);
    },
    { wrapper },
  );
  return queryClient;
}

beforeEach(() => {
  h.get.mockReset();
  h.onChange = null;
  h.get.mockImplementation(async (url: string) =>
    String(url).startsWith("/api/v1/conversations/counts")
      ? RESPOSTA_CONTAGENS
      : { data: [], meta: { has_more: false, cursor: null } },
  );
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => "visible",
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#4325 — a contagem das abas segue o evento do Realtime", () => {
  it("um evento de conversa refaz a contagem na janela, sem esperar o relógio", async () => {
    montar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(perguntasDeContagem()).toBe(1); // a primeira carga

    h.onChange!({ eventType: "UPDATE", new: { id: "c-9" } });

    // A janela das contagens é 10 s (`JANELA_DAS_CONTAGENS_MS`). Sem o conserto,
    // nada acontece aqui: o badge esperaria a rede de segurança de 5 min.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    expect(perguntasDeContagem(), "o evento não refez a contagem das abas").toBe(2);
  });

  it("tela PARADA sem evento: 4 minutos não fazem uma contagem nova", async () => {
    montar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(perguntasDeContagem()).toBe(1);

    // O relógio de 30 s produzia OITO contagens nesta janela (8 × 6 counts na
    // rota). A rede de segurança de 5 min produz zero — e os minutos 10 e 15
    // vêm depois, provando que ela continua armada (controle no outro caso).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    expect(perguntasDeContagem(), "a contagem ainda é refeita por tempo").toBe(1);
  });

  it("a rede de segurança de 5 min continua armada para o canal morto", async () => {
    montar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    // 1 (carga) + 2 (5 min e 10 min): o badge não fica congelado para sempre se
    // o Realtime cair sem a pessoa perceber — apenas deixa de ser o relógio de
    // 30 s o motor da atualização.
    expect(perguntasDeContagem()).toBe(3);
  });
});
