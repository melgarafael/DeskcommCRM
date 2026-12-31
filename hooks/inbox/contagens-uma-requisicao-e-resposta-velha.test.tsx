/**
 * #4325 (follow-up do #6147) — a junção das contagens não engole a invalidação
 * pós-escrita.
 *
 * O parecer do mantenedor mediu o furo: com uma requisição de contagem já em
 * voo, ler uma conversa chama `invalidateQueries(["conversation-counts"])`.
 * `pedirContagemCompleta` e `pedirContagemDaFila` devolviam a promessa que saiu
 * ANTES da escrita, nenhuma busca começava depois, e o número velho ficava até
 * o próximo ciclo. A junção precisa marcar o estado como sujo e disparar UMA
 * busca nova depois que a requisição em voo termina, agrupando os pedidos do
 * meio — como o `descarregar` de `recargaDasConversas.ts`.
 *
 * Os dois modos do hook são medidos: a contagem COMPLETA (abas) e a LEVE
 * (`somenteFila`, crachá).
 */
import type { ReactNode } from "react";

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG_COMPLETA = "00000000-0000-4000-8000-0000000000c1";
const ORG_FILA = "00000000-0000-4000-8000-0000000000c2";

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
  fila: 2,
  unassigned: 2,
  mine: 5,
  all: 8,
  closed: 12,
  archived: 3,
};

type ResultadoDaContagem = {
  data?: { fila?: number; unassigned?: number };
  refetch: () => Promise<unknown>;
};

function montar(usar: () => ResultadoDaContagem) {
  const qc = makeQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { ...renderHook(usar, { wrapper }), qc };
}

/** As URLs de contagem pedidas até agora. */
const pedidos = () => h.pendentes.filter((p) => p.url.startsWith("/api/v1/conversations/counts"));

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

async function responder(indice: number, dados: Record<string, unknown>) {
  const pendente = h.pendentes[indice];
  if (!pendente) throw new Error(`nenhuma requisição pendente em ${indice}`);
  await act(async () => {
    pendente.resolver({ data: dados });
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  h.pendentes.length = 0;
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => "visible",
  });
});

afterEach(() => {
  vi.useRealTimers();
});

async function medirAInvalidaçãoEmVoo(usar: () => ResultadoDaContagem) {
  const { result, qc } = montar(usar);
  await flush();
  expect(pedidos()).toHaveLength(1);

  // O número que a tela já mostrava antes da escrita.
  await responder(0, { ...CONTAGEM, fila: 2, unassigned: 2 });
  expect(result.current.data?.fila).toBe(2);

  // Uma busca já está na estrada (é o que o relógio/o evento provoca).
  await act(async () => {
    void result.current.refetch();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(pedidos()).toHaveLength(2);

  // A escrita invalida a contagem DUAS vezes enquanto a requisição está em voo:
  // as duas precisam agrupar numa única busca extra, depois que ela terminar.
  for (let i = 0; i < 2; i += 1) {
    await act(async () => {
      void qc.invalidateQueries({ queryKey: ["conversation-counts"] });
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  expect(pedidos(), "uma busca devia ter começado antes da requisição em voo terminar").toHaveLength(2);

  // A resposta da requisição que saiu ANTES da escrita chega com o número velho.
  await responder(1, { ...CONTAGEM, fila: 2, unassigned: 2 });

  expect(
    pedidos(),
    "a invalidação pós-escrita foi engolida pela requisição em voo",
  ).toHaveLength(3);

  // A busca extra começa depois da escrita e traz o número novo.
  await responder(2, { ...CONTAGEM, fila: 3, unassigned: 3 });
  expect(
    result.current.data?.fila,
    "o número velho ficou na tela depois da escrita",
  ).toBe(3);
}

describe("#4325 — invalidação pós-escrita com contagem em voo", () => {
  it("modo completa: marca suja, agrupa e busca de novo depois da requisição em voo", async () => {
    await medirAInvalidaçãoEmVoo(() => useConversationCounts(ORG_COMPLETA));
  });

  it("modo somenteFila: marca suja, agrupa e busca de novo depois da requisição em voo", async () => {
    await medirAInvalidaçãoEmVoo(() =>
      useConversationCounts(ORG_FILA, {}, { somenteFila: true }),
    );
  });
});
