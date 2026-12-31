/**
 * Um PostgREST de mentira que GUARDA: a escrita de uma chamada é o que a próxima
 * lê, e o filtro do UPDATE decide se ele alcança a linha. É o que deixa o teste
 * provar um compare-and-set. Só o que `lib/pagamentos` usa; `or` não filtra.
 */
type Linha = Record<string, unknown>;
type Erro = { code: string; message: string };

export function tabelasEmMemoria(tabelas: Record<string, Linha[]>, unicos: Record<string, string[]> = {}) {
  const rpcs: { nome: string; args: Record<string, unknown> }[] = [];
  let sequencia = 0;

  function from(nome: string) {
    const linhas = (tabelas[nome] ??= []);
    const filtros: ((l: Linha) => boolean)[] = [];
    let escrita: { tipo: "insert" | "update" | "delete"; valores: Linha } | null = null;
    let limite = Infinity;

    const rodar = (): { data: Linha[] | null; error: Erro | null; count: number } => {
      if (escrita?.tipo === "insert") {
        const nova: Linha = { id: `id-${++sequencia}`, created_at: new Date().toISOString(), ...escrita.valores };
        const colide = (unicos[nome] ?? []).some((c) => nova[c] != null && linhas.some((l) => l[c] === nova[c]));
        if (colide) return { data: null, error: { code: "23505", message: "duplicada" }, count: 0 };
        linhas.push(nova);
        return { data: [{ ...nova }], error: null, count: 1 };
      }
      const achadas = linhas.filter((l) => filtros.every((f) => f(l)));
      if (escrita?.tipo === "delete") for (const l of achadas) linhas.splice(linhas.indexOf(l), 1);
      else if (escrita) for (const l of achadas) Object.assign(l, escrita.valores);
      return { data: achadas.slice(0, limite).map((l) => ({ ...l })), error: null, count: achadas.length };
    };
    const uma = async () => {
      const r = rodar();
      return { ...r, data: r.data?.[0] ?? null };
    };
    const q = {
      select: () => q,
      order: () => q,
      or: () => q,
      limit: (n: number) => ((limite = n), q),
      insert: (valores: Linha) => ((escrita = { tipo: "insert", valores }), q),
      update: (valores: Linha) => ((escrita = { tipo: "update", valores }), q),
      delete: () => ((escrita = { tipo: "delete", valores: {} }), q),
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      neq: (c: string, v: unknown) => (filtros.push((l) => l[c] !== v), q),
      gte: (c: string, v: string) => (filtros.push((l) => String(l[c]) >= v), q),
      lt: (c: string, v: string) => (filtros.push((l) => String(l[c]) < v), q),
      is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), q),
      not: (c: string, _op: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) !== v), q),
      in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
      contains: (c: string, v: Linha) => (filtros.push((l) => Object.entries(v).every(([k, x]) => (l[c] as Linha | undefined)?.[k] === x)), q),
      maybeSingle: uma,
      single: uma,
      then: <A, B>(certo: (r: ReturnType<typeof rodar>) => A, errado?: (e: unknown) => B) => Promise.resolve().then(rodar).then(certo, errado),
    };
    return q;
  }
  const cliente = {
    from,
    rpc: async (nome: string, args: Record<string, unknown>) => {
      rpcs.push({ nome, args });
      return { data: null, error: null };
    },
  };
  return { cliente, tabelas, rpcs };
}
