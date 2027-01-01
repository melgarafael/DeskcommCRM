/**
 * Um PostgREST em memória, só com o que a lista e a poda de `api_tokens` usam.
 * Aplica os filtros de verdade e corta toda resposta em 1.000 linhas, sem avisar.
 */
export type Linha = Record<string, unknown>;

const MAX_ROWS = 1000;

/** LIKE do Postgres: `%`, `_` e o escape `\`. */
export function casaLike(valor: string, padrao: string): boolean {
  let regex = "";
  for (let i = 0; i < padrao.length; i += 1) {
    const c = padrao[i]!;
    if (c === "%") regex += ".*";
    else if (c === "_") regex += ".";
    else regex += (c === "\\" ? padrao[(i += 1)]! : c).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${regex}$`, "s").test(valor);
}

export function bancoFalso(
  tabelas: Record<string, Linha[]>,
  erros: Record<string, { message: string; code?: string }> = {},
) {
  const deletes: string[][] = [];
  const cliente = {
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      let ordem: string | null = null;
      let fatia: [number, number] = [0, MAX_ROWS - 1];
      let apaga = false;
      const texto = (l: Linha, c: string) => String(l[c]);
      const q = {
        select: () => q,
        delete: () => ((apaga = true), q),
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
        in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
        lt: (c: string, v: string) => (filtros.push((l) => l[c] != null && texto(l, c) < v), q),
        lte: (c: string, v: string) => (filtros.push((l) => l[c] != null && texto(l, c) <= v), q),
        gt: (c: string, v: string) => (filtros.push((l) => l[c] != null && texto(l, c) > v), q),
        like: (c: string, v: string) => (filtros.push((l) => casaLike(texto(l, c), v)), q),
        not: (c: string, op: string, v: string) => {
          if (op !== "like") throw new Error(`operador não coberto: ${op}`);
          filtros.push((l) => !casaLike(texto(l, c), v));
          return q;
        },
        order: (c: string) => ((ordem = c), q),
        range: (a: number, b: number) => ((fatia = [a, Math.min(b, a + MAX_ROWS - 1)]), q),
        limit: (n: number) => ((fatia = [0, Math.min(n, MAX_ROWS) - 1]), q),
        then(resolver: (v: unknown) => unknown) {
          if (erros[tabela]) {
            return Promise.resolve({ data: null, error: erros[tabela] }).then(resolver);
          }
          const todas = tabelas[tabela] ?? [];
          let linhas = todas.filter((l) => filtros.every((f) => f(l)));
          if (ordem) {
            const c = ordem;
            linhas = [...linhas].sort((a, b) => (texto(a, c) < texto(b, c) ? -1 : 1));
          }
          if (apaga) {
            deletes.push(linhas.map((l) => String(l.id)));
            tabelas[tabela] = todas.filter((l) => !linhas.includes(l));
          } else {
            linhas = linhas.slice(fatia[0], fatia[1] + 1);
          }
          return Promise.resolve({ data: linhas, error: null }).then(resolver);
        },
      };
      return q;
    },
  };
  return { cliente, tabelas, deletes };
}
