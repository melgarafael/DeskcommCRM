type Linha = Record<string, unknown>;

/**
 * `idempotency_keys` em memória, com o índice único da chave, para teste em que
 * `comIdempotencia` roda de verdade. Só as cadeias que ele usa.
 */
export function chavesEmMemoria(linhas: Linha[]) {
  return () => ({
    from: () => {
      const filtros: Array<(l: Linha) => boolean> = [];
      let patch: Linha | null = null;
      const rodar = () => {
        const alvo = linhas.filter((l) => filtros.every((f) => f(l)));
        if (patch) for (const l of alvo) Object.assign(l, patch);
        return alvo;
      };
      const cadeia = {
        select: () => cadeia,
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), cadeia),
        gt: (c: string, v: string) => (filtros.push((l) => String(l[c]) > v), cadeia),
        update: (p: Linha) => ((patch = p), cadeia),
        insert: async (nova: Linha) => {
          if (linhas.some((l) => ["organization_id", "key", "endpoint"].every((c) => l[c] === nova[c]))) {
            return { error: { code: "23505" } };
          }
          linhas.push({ id: `linha-${linhas.length + 1}`, ...nova });
          return { error: null };
        },
        maybeSingle: async () => ({ data: rodar()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rodar(), error: null }).then(ok),
      };
      return cadeia;
    },
  });
}
