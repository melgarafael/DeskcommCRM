import { describe, expect, it, vi } from "vitest";

import { consultarConversasDoSilencio } from "@/lib/followup/silence-sweep";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * #6458 (item 1) — a leitura de conversas da varredura de silêncio era UMA
 * consulta sem `.range()` na tabela externa: o PostgREST corta em max_rows
 * (1000) sem erro, e conversas além da primeira página nunca entravam na
 * varredura. Este teste usa um builder falso que fatia um conjunto de 1001
 * linhas exatamente como o PostgREST fatiaria por `.range()`, e prova que a
 * leitura pagina até o fim.
 */

type Chamada = {
  range?: [number, number];
  orders: Array<{ coluna: string; opts?: Record<string, unknown> }>;
  selects: Array<{ colunas: string; opts?: unknown }>;
};

function criarAdminFalso(linhas: Array<{ id: string }>) {
  const chamadas: Chamada[] = [];

  function criarBuilder() {
    const chamada: Chamada = { orders: [], selects: [] };
    chamadas.push(chamada);

    const builder: Record<string, unknown> = {
      select(colunas: string, opts?: unknown) {
        chamada.selects.push({ colunas, opts });
        return builder;
      },
      eq() {
        return builder;
      },
      not() {
        return builder;
      },
      order(coluna: string, opts?: Record<string, unknown>) {
        chamada.orders.push({ coluna, opts });
        return builder;
      },
      limit() {
        return builder;
      },
      range(inicio: number, fim: number) {
        chamada.range = [inicio, fim];
        return builder;
      },
      // O await da cadeia resolve a fatia pedida (ou o primeiro lote de 1000
      // quando a consulta antiga não chama `.range()`).
      then(resolve: (v: unknown) => unknown) {
        const [inicio, fim] = chamada.range ?? [0, 999];
        const data = linhas.slice(inicio, fim + 1);
        return Promise.resolve(
          resolve({ data, error: null, count: linhas.length }),
        );
      },
    };
    return builder;
  }

  const admin = {
    from: vi.fn(() => criarBuilder()),
  } as unknown as SupabaseClient;

  return { admin, chamadas };
}

describe("consultarConversasDoSilencio — paginação completa (#6458 item 1)", () => {
  it("lê além da primeira página de 1000 sem perder a cauda", async () => {
    const linhas = Array.from({ length: 1001 }, (_, i) => ({ id: `c${i}` }));
    const { admin, chamadas } = criarAdminFalso(linhas);

    const resultado = await consultarConversasDoSilencio(admin, "org-1");

    expect(resultado).toHaveLength(1001);
    expect(resultado[0]!.id).toBe("c0");
    expect(resultado[1000]!.id).toBe("c1000");

    // Duas páginas: 0..999 e 1000..1999.
    const ranges = chamadas.map((c) => c.range).filter(Boolean);
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("pede ordem determinística na tabela externa para as páginas não mudarem", async () => {
    const linhas = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}` }));
    const { admin, chamadas } = criarAdminFalso(linhas);

    await consultarConversasDoSilencio(admin, "org-1");

    const ordensExternas = chamadas[0]!.orders.filter(
      (o) => !o.opts?.referencedTable,
    );
    expect(ordensExternas.some((o) => o.coluna === "id")).toBe(true);
    // O order do embed de messages (última inbound) permanece.
    expect(
      chamadas[0]!.orders.some(
        (o) => o.coluna === "sent_at" && o.opts?.referencedTable === "messages",
      ),
    ).toBe(true);
  });
});
