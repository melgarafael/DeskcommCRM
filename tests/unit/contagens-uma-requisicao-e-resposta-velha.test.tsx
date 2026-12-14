/**
 * #4325 (última fatia) — uma requisição por recorte, e a resposta velha não
 * derruba a nova.
 *
 * ─── O que ainda estava na main ────────────────────────────────────────────
 *
 * O relógio já não corre com a aba oculta (#4325, `contagens-param-de-polling-
 * com-aba-oculta`), o badge já pede só a Fila (`?somente=fila`, #4326) e dentro
 * do Inbox o motor é o evento (`contagens-seguem-o-evento`). O que sobrava era
 * a CONTABILIDADE da requisição:
 *
 *  - `refetchInterval` e a invalidação por evento se cruzam, e o react-query
 *    CANCELA a busca em curso para começar outra: dois GET para a mesma
 *    pergunta, o primeiro pago no servidor para ser jogado fora. É o defeito
 *    que `recargaDasConversas.ts` já consertou para a LISTA, ainda aberto nas
 *    contagens — onde cada GET varre a organização;
 *  - o crachá e as abas pedem o MESMO recorte em duas URLs (leve e completa).
 *    Com a completa na estrada, a leve é requisição redundante: a resposta
 *    completa já traz `fila`/`unassigned` do mesmo placar;
 *  - e, quando as duas correm, a que sai depois pode ser a MAIS VELHA — o
 *    crachá escreveria `fila = 5` por cima da `fila = 3` que a contagem
 *    completa acabou de trazer. Dois números para a mesma coisa na mesma tela.
 *
 * ─── O que este arquivo mede ───────────────────────────────────────────────
 *
 * Com relógio falso, o cliente da produção (`makeQueryClient`) e um `get` cuja
 * resposta o teste controla (promessas pendentes resolvidas na ordem que
 * interessa):
 *
 *  1. CONTROLE — 5 ciclos com a aba oculta: zero requisição (a regra da fatia
 *     anterior continua de pé);
 *  2. CONTROLE — visível: uma requisição por ciclo, nem a mais nem a menos;
 *  3. duas chamadas simultâneas do mesmo recorte: UMA requisição;
 *  4. a completa na estrada + o crachá montando: UMA requisição (o crachá lê o
 *     recorte que já está sendo buscado);
 *  5. resposta fora de ordem: a velha é DESCARTADA, e o número que fica é o da
 *     mais nova;
 *  6. CONTROLE — o número exibido não muda: `fila`/`unassigned` continuam sendo
 *     o mesmo campo do mesmo placar, e os outros campos da contagem completa
 *     (histórico, truncadas) atravessam intactos.
 *
 * SABOTAGEM: (a) devolver `buscar()` sempre, sem olhar o voo, deixa o caso 3
 * vermelho (2 requisições); (b) tirar o `daCompleta ??` do crachá deixa o caso
 * 4 vermelho (2 requisições); (c) tirar a comparação de sequência deixa o caso
 * 5 vermelho (o crachá termina com 5, não com 3).
 */
import type { ReactNode } from "react";

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const OUTRA_ORG = "00000000-0000-4000-8000-0000000000bb";

/** Uma resposta que o teste resolve quando quiser — e na ordem que quiser. */
type Pendente = {
  url: string;
  resolver: (valor: unknown) => void;
  rejeitar: (erro: unknown) => void;
};

const h = vi.hoisted(() => ({
  pendentes: [] as Pendente[],
  get: vi.fn(
    (url: string) =>
      new Promise((resolver, rejeitar) => {
        h.pendentes.push({ url: String(url), resolver, rejeitar });
      }),
  ),
}));

vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => h.get(url) } }));

import { useConversationCounts } from "@/hooks/inbox/useConversationCounts";
import { makeQueryClient } from "@/lib/query/client";

const CONTAGEM = {
  fila: 4,
  unassigned: 4,
  mine: 6,
  all: 9,
  closed: 12,
  archived: 3,
};

function montar<T>(usar: () => T, qc = makeQueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { ...renderHook(usar, { wrapper }), qc };
}

/** As URLs de contagem pedidas até agora (a lista é outra rota e não entra). */
const pedidos = () => h.pendentes.filter((p) => p.url.startsWith("/api/v1/conversations/counts"));

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** Resolve a n-ésima resposta pendente de contagem com um payload. */
async function responder(indice: number, dados: Record<string, unknown>) {
  const pendente = h.pendentes[indice];
  if (!pendente) throw new Error(`nenhuma requisição pendente em ${indice}`);
  await act(async () => {
    pendente.resolver({ data: dados });
    await vi.advanceTimersByTimeAsync(0);
  });
}

function visibilidade(estado: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => estado });
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  h.pendentes.length = 0;
  vi.useFakeTimers();
  visibilidade("visible");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#4325 — a requisição das contagens não se repete", () => {
  it("CONTROLE: 5 ciclos com a aba oculta não fazem requisição nenhuma", async () => {
    montar(() => useConversationCounts(ORG, {}, { somenteFila: true }));
    await flush();
    expect(pedidos()).toHaveLength(1); // a carga
    await responder(0, { fila: 4, unassigned: 4 });

    await act(async () => {
      visibilidade("hidden");
      await vi.advanceTimersByTimeAsync(5 * 30_000);
    });

    expect(pedidos(), "com a aba oculta o ciclo voltou a bater no servidor").toHaveLength(1);
  });

  it("CONTROLE: visível, UM pedido por ciclo — 5 ciclos, 5 pedidos", async () => {
    montar(() => useConversationCounts(ORG, {}, { somenteFila: true }));
    await flush();
    expect(pedidos()).toHaveLength(1);
    await responder(0, { fila: 4, unassigned: 4 });

    for (let ciclo = 1; ciclo <= 5; ciclo += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(pedidos(), `o ciclo ${ciclo} não pediu exatamente uma vez`).toHaveLength(1 + ciclo);
      await responder(pedidos().length - 1, { fila: 4, unassigned: 4 });
    }
  });

  it("duas chamadas simultâneas do mesmo recorte viram UMA requisição", async () => {
    const { result } = montar(() => useConversationCounts(ORG));
    await flush();
    expect(pedidos()).toHaveLength(1);
    await responder(0, CONTAGEM);

    // O relógio e o evento pedem no mesmo instante: o react-query cancela a
    // busca em curso e começa outra. Sem a promessa guardada, são dois GET.
    await act(async () => {
      void result.current.refetch();
      void result.current.refetch();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(pedidos(), "as duas chamadas viraram duas requisições").toHaveLength(2);
    await responder(1, CONTAGEM);
    expect(result.current.data?.fila).toBe(4);
  });

  it("com a contagem COMPLETA na estrada, o crachá não pede a dele", async () => {
    const qc = makeQueryClient();
    montar(() => useConversationCounts(ORG), qc);
    await flush();
    expect(pedidos()).toHaveLength(1);

    // O crachá do shell monta com as abas abertas: mesmo recorte, e a completa
    // já está sendo buscada — a resposta dela traz `fila` do MESMO placar.
    const cracha = montar(() => useConversationCounts(ORG, {}, { somenteFila: true }), qc);
    await flush();

    expect(pedidos(), "o crachá pediu de novo o recorte que já estava em voo").toHaveLength(1);
    await responder(0, CONTAGEM);
    expect(cracha.result.current.data?.fila).toBe(CONTAGEM.fila);
    expect(cracha.result.current.data?.unassigned).toBe(CONTAGEM.fila);
  });

  it("resposta fora de ordem não sobrescreve a mais nova", async () => {
    const qc = makeQueryClient();
    // O crachá começa primeiro (é o shell, que renderiza antes da tela) e a
    // resposta dele demora. As abas chegam depois e respondem ANTES.
    const cracha = montar(() => useConversationCounts(ORG, {}, { somenteFila: true }), qc);
    await flush();
    expect(pedidos()).toHaveLength(1);

    const abas = montar(() => useConversationCounts(ORG), qc);
    await flush();
    expect(pedidos()).toHaveLength(2);

    await responder(1, { ...CONTAGEM, fila: 3, unassigned: 3 });
    expect(abas.result.current.data?.fila).toBe(3);

    // A resposta VELHA do crachá chega por último, com o número de antes.
    await responder(0, { fila: 5, unassigned: 5 });

    expect(
      cracha.result.current.data?.fila,
      "a resposta velha do crachá derrubou o número novo das abas",
    ).toBe(3);
    expect(abas.result.current.data?.fila).toBe(3);
  });

  it("trocar de organização não reaproveita a requisição da outra", async () => {
    const qc = makeQueryClient();
    // A rota lê a organização ATIVA: a mesma URL é outra pergunta em cada
    // empresa. Se a chave do voo fosse só a URL, a segunda tela esperaria a
    // resposta da primeira e mostraria o número da outra organização.
    const primeira = montar(() => useConversationCounts(ORG), qc);
    await flush();
    const segunda = montar(() => useConversationCounts(OUTRA_ORG), qc);
    await flush();

    expect(pedidos()).toHaveLength(2);
    await responder(1, { ...CONTAGEM, fila: 77, unassigned: 77 });
    await responder(0, { ...CONTAGEM, fila: 11, unassigned: 11 });

    expect(primeira.result.current.data?.fila).toBe(11);
    expect(segunda.result.current.data?.fila).toBe(77);
  });

  it("CONTROLE: o número exibido não muda — fila, unassigned e o resto do placar", async () => {
    const { result } = montar(() => useConversationCounts(ORG));
    await flush();
    await responder(0, { ...CONTAGEM, truncadas: ["archived"] });

    expect(result.current.data?.fila).toBe(4);
    expect(result.current.data?.unassigned).toBe(4);
    expect(result.current.data?.mine).toBe(6);
    expect(result.current.data?.all).toBe(9);
    expect(result.current.data?.closed).toBe(12);
    expect(result.current.data?.archived).toBe(3);
    expect(result.current.data?.truncadas).toEqual(["archived"]);
  });
});
