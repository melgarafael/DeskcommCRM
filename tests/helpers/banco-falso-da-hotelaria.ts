/**
 * O BANCO FALSO DA HOTELARIA — um PostgREST de memória que APLICA os filtros e
 * RECUSA consulta sem organização.
 *
 * Nasceu da observação do Verificador na T3 (DES-2525): o dublê da ingestão não
 * conferia o `.eq("organization_id", …)`, então tirar o filtro não deixava nada
 * vermelho. Aqui toda consulta às tabelas do módulo (`hotelaria_*`) e às de
 * núcleo que a rota toca com service role precisa citar a organização — num
 * filtro `eq` ou na própria linha inserida — senão o dublê LANÇA, e a rota
 * responde 500 no teste. A única exceção é a leitura da propriedade pelo
 * `path_token` do webhook: é ela que DESCOBRE a organização (fonte confiável,
 * o token é único).
 *
 * O que ele NÃO prova: que a RLS e o Postgres reagem assim (suíte de banco).
 */
export type Linha = Record<string, unknown>;
type Erro = { message: string; code?: string };
type Resultado = { data: unknown; error: Erro | null };

export type Chamada = {
  tabela: string;
  operacao: "select" | "insert" | "update" | "delete";
  filtros: Array<[string, unknown]>;
};

/** Tabelas em que o dublê exige a organização. */
const EXIGEM_ORGANIZACAO = /^(hotelaria_|trabalhadores_|idempotency_keys$|agent_inbox_items$|organizations$)/;

/** Índices únicos que o dublê imita (por tabela): as colunas que não se repetem. */
const UNICOS: Record<string, string[][]> = {
  idempotency_keys: [["organization_id", "key", "endpoint"]],
};

type Predicado = (l: Linha) => boolean;

function comparar(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a ?? "").localeCompare(String(b ?? ""));
}

/** `col.op.valor` → predicado. Só os operadores que as rotas usam. */
function termo(texto: string): Predicado {
  const m = /^([a-z_]+)\.(eq|gt|lt|gte|lte)\.(.*)$/.exec(texto.trim());
  if (!m) throw new Error(`banco falso: termo de or() não entendido: ${texto}`);
  const [, coluna, op, valor] = m as unknown as [string, string, string, string];
  return (l) => {
    const c = comparar(l[coluna], valor);
    return op === "eq" ? c === 0 : op === "gt" ? c > 0 : op === "lt" ? c < 0 : op === "gte" ? c >= 0 : c <= 0;
  };
}

/** Divide no nível de cima (vírgulas fora de parênteses). */
function partes(texto: string): string[] {
  const saida: string[] = [];
  let nivel = 0;
  let atual = "";
  for (const ch of texto) {
    if (ch === "(") nivel += 1;
    if (ch === ")") nivel -= 1;
    if (ch === "," && nivel === 0) {
      saida.push(atual);
      atual = "";
    } else atual += ch;
  }
  if (atual) saida.push(atual);
  return saida;
}

function expressao(texto: string): Predicado {
  const t = texto.trim();
  if (t.startsWith("and(") && t.endsWith(")")) {
    const ps = partes(t.slice(4, -1)).map(expressao);
    return (l) => ps.every((p) => p(l));
  }
  return termo(t);
}

export function bancoFalsoDaHotelaria(opcoes: {
  /**
   * Tabelas em que um SELECT sem organização é legítimo: a varredura de um robô
   * da instalação, que lê a organização da própria linha. Escrita continua
   * exigindo a organização.
   */
  varreduraSemOrganizacao?: readonly string[];
  /** Simulate a server row cap or an error after the query filters and limit. */
  selectPage?: (table: string, rows: Linha[]) => Resultado;
} = {}) {
  const tabelas = new Map<string, Linha[]>();
  const chamadas: Chamada[] = [];
  const rpcs: Array<{ nome: string; args: Linha }> = [];
  let sequencia = 0;
  let respostaDaRpc: ((nome: string, args: Linha) => Resultado) | null = null;

  const linhasDe = (tabela: string): Linha[] => {
    if (!tabelas.has(tabela)) tabelas.set(tabela, []);
    return tabelas.get(tabela)!;
  };

  function consulta(tabela: string, operacao: Chamada["operacao"]) {
    const filtros: Array<[string, unknown]> = [];
    const predicados: Predicado[] = [];
    const ordens: Array<{ coluna: string; ascendente: boolean; nulosPrimeiro: boolean }> = [];
    let limite: number | null = null;
    let alteracao: Linha | null = null;
    let novas: Linha[] = [];

    const casa = (l: Linha) => filtros.every(([c, v]) => l[c] === v) && predicados.every((p) => p(l));

    const conferirOrganizacao = () => {
      if (!EXIGEM_ORGANIZACAO.test(tabela)) return;
      if (tabela === "hotelaria_propriedades" && operacao === "select" && filtros.some(([c]) => c === "path_token")) return;
      if (tabela === "organizations" && filtros.some(([c]) => c === "id")) return;
      if (operacao === "select" && opcoes.varreduraSemOrganizacao?.includes(tabela)) return;
      const temNoFiltro = filtros.some(([c]) => c === "organization_id");
      const temNaLinha = operacao === "insert" && novas.length > 0 && novas.every((l) => typeof l.organization_id === "string");
      if (!temNoFiltro && !temNaLinha) {
        throw new Error(`banco falso: ${operacao} em ${tabela} sem organization_id`);
      }
    };

    const executar = (): Resultado => {
      chamadas.push({ tabela, operacao, filtros: filtros.map((f) => [...f] as [string, unknown]) });
      conferirOrganizacao();
      const todas = linhasDe(tabela);

      if (operacao === "insert") {
        for (const nova of novas) {
          for (const cols of UNICOS[tabela] ?? []) {
            if (todas.some((l) => cols.every((c) => l[c] === nova[c]))) {
              return { data: null, error: { message: "duplicate key value", code: "23505" } };
            }
          }
        }
        const gravadas = novas.map((l) => ({ ...l, id: l.id ?? `${tabela}-${++sequencia}` }));
        todas.push(...gravadas);
        return { data: gravadas.map((l) => ({ ...l })), error: null };
      }

      const alvo = todas.filter(casa);
      if (operacao === "update") {
        for (const l of alvo) Object.assign(l, alteracao);
        return { data: alvo.map((l) => ({ ...l })), error: null };
      }
      if (operacao === "delete") {
        let fora = alvo;
        if (ordens.length > 0) fora = ordenar(fora);
        if (limite !== null) fora = fora.slice(0, limite);
        tabelas.set(tabela, todas.filter((l) => !fora.includes(l)));
        return { data: fora.map((l) => ({ ...l })), error: null };
      }
      let resultado = ordenar(alvo).map((l) => ({ ...l }));
      if (limite !== null) resultado = resultado.slice(0, limite);
      if (opcoes.selectPage) return opcoes.selectPage(tabela, resultado);
      return { data: resultado, error: null };
    };

    const ordenar = (linhas: Linha[]) =>
      [...linhas].sort((a, b) => {
        for (const o of ordens) {
          const va = a[o.coluna];
          const vb = b[o.coluna];
          const nulo = (v: unknown) => v === null || v === undefined;
          if (nulo(va) !== nulo(vb)) return nulo(va) === o.nulosPrimeiro ? -1 : 1;
          const c = comparar(va, vb);
          if (c !== 0) return o.ascendente ? c : -c;
        }
        return 0;
      });

    const construtor = {
      select(_cols?: string) { return construtor; },
      eq(coluna: string, valor: unknown) { filtros.push([coluna, valor]); return construtor; },
      neq(coluna: string, valor: unknown) { predicados.push((l) => l[coluna] !== valor); return construtor; },
      in(coluna: string, valores: readonly unknown[]) { predicados.push((l) => valores.includes(l[coluna])); return construtor; },
      is(coluna: string, valor: unknown) { predicados.push((l) => (valor === null ? l[coluna] === null || l[coluna] === undefined : l[coluna] === valor)); return construtor; },
      gt(coluna: string, valor: unknown) { predicados.push((l) => comparar(l[coluna], valor) > 0); return construtor; },
      gte(coluna: string, valor: unknown) { predicados.push((l) => comparar(l[coluna], valor) >= 0); return construtor; },
      lt(coluna: string, valor: unknown) { predicados.push((l) => comparar(l[coluna], valor) < 0); return construtor; },
      lte(coluna: string, valor: unknown) { predicados.push((l) => comparar(l[coluna], valor) <= 0); return construtor; },
      or(texto: string) {
        const ps = partes(texto).map(expressao);
        predicados.push((l) => ps.some((p) => p(l)));
        return construtor;
      },
      order(coluna: string, opcoes?: { ascending?: boolean; nullsFirst?: boolean }) {
        const ascendente = opcoes?.ascending !== false;
        ordens.push({ coluna, ascendente, nulosPrimeiro: opcoes?.nullsFirst ?? !ascendente });
        return construtor;
      },
      limit(n: number) { limite = n; return construtor; },
      insert(l: Linha | Linha[]) { novas = Array.isArray(l) ? l : [l]; return construtor; },
      update(a: Linha) { alteracao = a; return construtor; },
      delete() { return construtor; },
      async maybeSingle() {
        const r = executar();
        if (r.error) return { data: null, error: r.error };
        return { data: (r.data as Linha[])[0] ?? null, error: null };
      },
      async single() { return construtor.maybeSingle(); },
      then<A, B>(ok?: ((v: Resultado) => A | PromiseLike<A>) | null, falha?: ((e: unknown) => B | PromiseLike<B>) | null) {
        return new Promise<Resultado>((resolve) => resolve(executar())).then(ok, falha);
      },
    };
    return construtor;
  }

  const cliente = {
    from(tabela: string) {
      return {
        select: (cols?: string) => consulta(tabela, "select").select(cols),
        insert: (l: Linha | Linha[]) => consulta(tabela, "insert").insert(l),
        update: (a: Linha) => consulta(tabela, "update").update(a),
        delete: () => consulta(tabela, "delete"),
      };
    },
    async rpc(nome: string, args: Linha = {}) {
      rpcs.push({ nome, args });
      if (respostaDaRpc) return respostaDaRpc(nome, args);
      return { data: null, error: { message: `rpc não dublada: ${nome}` } };
    },
  };

  return {
    cliente,
    chamadas,
    rpcs,
    semear(tabela: string, linhas: Linha[]) {
      linhasDe(tabela).push(...linhas.map((l) => ({ ...l })));
    },
    linhas: (tabela: string) => linhasDe(tabela).map((l) => ({ ...l })),
    /** Chamadas de ESCRITA — a prova de que a recusa não escreveu. */
    escritas: () => chamadas.filter((c) => c.operacao !== "select"),
    responderRpc(fn: (nome: string, args: Linha) => Resultado) {
      respostaDaRpc = fn;
    },
  };
}
