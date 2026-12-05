import { describe, expect, it } from "vitest";

import { IDS_POR_LOTE } from "./em-lotes";
import { LOTES_SIMULTANEOS, lerPaginadoEmLotes } from "./pagina";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${String(i).padStart(5, "0")}`);
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Uma consulta falsa que mede quantos lotes estão no ar ao mesmo tempo. */
function bancoLento(opts: { falhaNoLote?: number } = {}) {
  const pedidos: number[] = [];
  let noAr = 0;
  let pico = 0;
  return {
    pedidos,
    pico: () => pico,
    consulta: async (lote: string[], inicio: number) => {
      const n = Number(lote[0]!.slice(3)) / IDS_POR_LOTE;
      pedidos.push(n);
      noAr++;
      pico = Math.max(pico, noAr);
      // Os primeiros lotes demoram MAIS: a resposta chega fora de ordem.
      await espera(n % LOTES_SIMULTANEOS === 0 ? 15 : 2);
      noAr--;
      if (n === opts.falhaNoLote) return { data: null, error: { message: "caiu" }, count: null };
      return { data: lote.slice(inicio), error: null, count: lote.length };
    },
  };
}

describe("lerPaginadoEmLotes — lotes em paralelo, com teto (#4321)", () => {
  it("vai em até LOTES_SIMULTANEOS por vez e devolve as linhas na ordem dos lotes", async () => {
    const banco = bancoLento();
    const todos = ids(37 * IDS_POR_LOTE);
    const r = await lerPaginadoEmLotes<string>(todos, banco.consulta);

    expect(banco.pico()).toBe(LOTES_SIMULTANEOS);
    expect(banco.pedidos).toHaveLength(37);
    expect(r).toEqual({ linhas: todos, truncado: false, erro: null });
  });

  it("menos lotes que o teto: todos juntos, e nada além deles", async () => {
    const banco = bancoLento();
    const r = await lerPaginadoEmLotes<string>(ids(250), banco.consulta);
    expect(banco.pico()).toBe(3);
    expect(r.linhas).toHaveLength(250);
  });

  it("erro num lote: sai o erro com o que veio ANTES dele, e a fila para", async () => {
    const banco = bancoLento({ falhaNoLote: 2 });
    const r = await lerPaginadoEmLotes<string>(ids(37 * IDS_POR_LOTE), banco.consulta);

    expect(r.erro).toBe("caiu");
    expect(r.linhas).toEqual(ids(2 * IDS_POR_LOTE));
    expect(banco.pedidos.length).toBeLessThan(37);
  });
});
