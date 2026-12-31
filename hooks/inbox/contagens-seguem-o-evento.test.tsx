/**
 * #4325 — a contagem das abas segue o EVENTO, não o relógio.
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
 * realtime estar morto.
 *
 * ─── O CR do mantenedor (PR #5403) ──────────────────────────────────────────
 * O mesmo número aparece FORA do Inbox: `components/shell/ContadorDaFila.tsx`
 * usa `useConversationCounts` no menu lateral e na barra inferior, em toda
 * tela — e o canal (`useConversationsRealtime`) só é montado em
 * `components/inbox/InboxLayout.tsx`. Com o relógio a 5 min em toda parte, o
 * aviso "conversas esperando uma pessoa" passou a demorar até 5 min no Kanban
 * e na Agenda, onde ele existe justamente para ver a passagem da IA. Duas
 * regras saíram daí, e as duas estão medidas aqui:
 *
 *  1. SEM canal montado (só o badge, em qualquer tela fora do Inbox) a
 *     cadência é a de hoje: 30 s. Quatro minutos e cinquenta e nove segundos
 *     produzem dez contagens — o número do parecer, medido com o hook da main.
 *     COM o canal montado, a mesma janela produz UMA (a carga).
 *  2. Canal "subscribed" e morto em silêncio (não entrega nada): o
 *     `refetchDeSeguranca` da lista cura a LISTA em 45 s, e o badge se cura
 *     junto — não pode esperar os 5 min do relógio de segurança.
 *
 * Os números que importam, todos com relógio falso e com o MESMO cliente da
 * produção (`makeQueryClient`):
 *  - um evento → a contagem é refeita na janela de 10 s, sem esperar 5 min;
 *  - tela parada, sem evento, dentro do Inbox → 4 min não produzem requisição;
 *  - a mesma janela só com o badge (fora do Inbox) → dez requisições;
 *  - morte silenciosa do canal → a contagem se cura no mesmo tique de 45 s que
 *    cura a lista.
 *
 * SABOTAGEM: (a) tirar a chamada de `agendarAtualizacaoDasContagens` do
 * `onChange` (`useConversationsRealtime.ts`) deixa o primeiro caso vermelho
 * (1 requisição em vez de 2); (b) escolher sempre o intervalo de 5 min, sem
 * olhar se o canal está montado, deixa o caso "fora do Inbox" vermelho (1 em
 * vez de 10); (c) tirar a cura do badge quando o vigia da lista detecta perda
 * deixa o último caso vermelho (1 em vez de 2); (d) voltar o relógio para 30 s
 * deixa o segundo vermelho (9 em vez de 1). Um teste que passa dos dois jeitos
 * não prova nada.
 */
import type { ReactNode } from "react";

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const RESPOSTA_CONTAGENS = {
  data: { fila: 1, unassigned: 1, mine: 2, all: 3, closed: 71, archived: 29 },
};

type LinhaDaLista = { id: string; last_message_at: string | null };

/**
 * Os filtros da tela, ESTÁVEIS entre renders — como no `InboxLayout`, que os
 * monta em `useMemo`. Identidade nova a cada render recriaria a `queryKey` e,
 * com ela, o `verificar` do `useRefetchDeSeguranca` (que reinicia o relógio de
 * 45 s): a conferência nunca chegaria ao tique e o teste mediria um caminho que
 * a tela não percorre.
 */
const FILTROS = {};

const h = vi.hoisted(() => ({
  onChange: null as null | ((payload: unknown) => void),
  get: vi.fn(),
  /**
   * A ref do instante da última entrega do canal. IDENTIDADE ESTÁVEL de
   * propósito: `useRefetchDeSeguranca` a recebe por parâmetro, e uma ref nova a
   * cada render recriaria o `verificar` e reiniciaria o relógio de 45 s — o
   * teste de cura nunca chegaria ao tique.
   */
  ultimaEntrega: { current: null as number | null },
  /** O que a rota da lista devolve AGORA — o teste troca para simular novidade. */
  lista: [] as LinhaDaLista[],
}));

vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (cfg: { onChange: (payload: unknown) => void }) => {
    h.onChange = cfg.onChange;
    return { status: "subscribed", ultimaEntrega: h.ultimaEntrega };
  },
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => h.get(url) } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: () => undefined }));

import { useConversationCounts } from "@/hooks/inbox/useConversationCounts";
import { useConversationsRealtime } from "@/hooks/inbox/useConversationsRealtime";
import { useMinhasNaoLidas } from "@/hooks/inbox/useMinhasNaoLidas";
import { makeQueryClient } from "@/lib/query/client";

/** Quantas vezes a rota de contagem foi perguntada (a lista é outra URL). */
const perguntasDeContagem = () =>
  h.get.mock.calls.filter(([u]) => String(u).startsWith("/api/v1/conversations/counts")).length;

function comCliente(usar: () => void) {
  const queryClient = makeQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  renderHook(usar, { wrapper });
  return queryClient;
}

/** O Inbox: canal da lista E badge no shell. */
function montarInbox() {
  return comCliente(() => {
    useConversationsRealtime(FILTROS, ORG);
    useConversationCounts(ORG);
  });
}

/**
 * FORA do Inbox (Kanban, Agenda, qualquer tela): o badge do shell monta
 * sozinho — `useConversationsRealtime` NÃO está na árvore.
 */
function montarSomenteBadge() {
  return comCliente(() => {
    useConversationCounts(ORG);
  });
}

beforeEach(() => {
  h.get.mockReset();
  h.onChange = null;
  h.ultimaEntrega.current = null;
  h.lista = [];
  h.get.mockImplementation(async (url: string) => {
    if (String(url).startsWith("/api/v1/conversations/counts")) return RESPOSTA_CONTAGENS;
    return { data: h.lista, meta: { has_more: false, cursor: null } };
  });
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
    montarInbox();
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

  it("tela PARADA sem evento, dentro do Inbox: 4 minutos não fazem uma contagem nova", async () => {
    montarInbox();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(perguntasDeContagem()).toBe(1);

    // O relógio de 30 s produzia OITO contagens nesta janela (8 × 6 counts na
    // rota). Com o canal montado, a rede de segurança de 5 min produz zero — e
    // as conferências de 45 s do `refetchDeSeguranca` da lista, que rodam cinco
    // vezes aqui, também não tocam o badge (o canal não perdeu nada).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    expect(perguntasDeContagem(), "a contagem ainda é refeita por tempo").toBe(1);
  });

  it("FORA do Inbox (só o badge, sem canal): a cadência de 30 s de hoje continua valendo", async () => {
    montarSomenteBadge();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(perguntasDeContagem()).toBe(1);

    // O número do parecer do mantenedor: com o `useConversationCounts` da main,
    // 4 min 59 s só com o badge montado davam DEZ requisições. É o aviso
    // "conversas esperando uma pessoa" que quem está no Kanban ou na Agenda usa
    // para ver a passagem da IA — ele não pode ficar mais lento que hoje.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000 + 59_000);
    });
    expect(
      perguntasDeContagem(),
      "fora do Inbox o badge da fila ficou mais lento que os 30 s de hoje",
    ).toBe(10);
  });

  it("canal MORTO em silêncio: a contagem se cura junto com a lista, no tique de 45 s", async () => {
    montarInbox();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(perguntasDeContagem()).toBe(1);

    // O canal responde "subscribed" e nunca entrega nada (morte silenciosa).
    // Enquanto isso o servidor mudou: chegou conversa nova. Nenhum evento chega,
    // então quem descobre a perda é o `refetchDeSeguranca` da lista (45 s).
    h.lista = [{ id: "c-1", last_message_at: "2026-12-06T12:00:00.000Z" }];

    await act(async () => {
      await vi.advanceTimersByTimeAsync(46_000);
    });

    // Sem a cura do badge, o número ficaria parado até a rede de 5 min — a lista
    // já estaria certa e o badge mentindo.
    expect(perguntasDeContagem(), "o badge não se curou junto com a lista").toBe(2);
  });

  it("a rede de segurança de 5 min continua armada para o canal morto", async () => {
    montarInbox();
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

describe("as não lidas (número amarelo) usam a mesma cadência", () => {
  it("dentro do Inbox, 4 minutos parados não refazem a consulta", async () => {
    comCliente(() => {
      useConversationsRealtime(FILTROS, ORG);
      useMinhasNaoLidas(ORG);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    expect(perguntasDeContagem()).toBe(1);
  });

  it("fora do Inbox continua a cada 30 s", async () => {
    comCliente(() => {
      useMinhasNaoLidas(ORG);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000 + 59_000);
    });
    expect(perguntasDeContagem()).toBe(10);
  });
});
