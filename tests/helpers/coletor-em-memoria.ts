/**
 * O cliente falso do coletor que responde com LINHAS EM MEMÓRIA.
 *
 * A consulta é montada em `consulta-do-coletor.ts` (a superfície e a recusa do
 * que ela não tem). Aqui ela é respondida como o Postgres responderia: filtra,
 * ordena, pagina e devolve só as colunas pedidas, com `null` no que a linha não
 * tem. Os testes que usam isto medem o coletor, não o dublê — por isso os
 * filtros nunca são decorativos.
 */
import {
  clienteDoColetor,
  type ErroDoBanco,
  type Filtro,
  type Linha,
  type Ordem,
  type PlanoDaConsulta,
  type Valor,
} from "./consulta-do-coletor";

export type { ErroDoBanco, Linha };

/** O que foi pedido numa consulta executada, para o caso conferir. */
export interface ConsultaExecutada {
  tabela: string;
  /** O texto passado a `select()`. */
  colunas: string;
  /** As colunas de `order()`, na ordem em que foram pedidas. */
  ordens: string[];
  /** O que `limit()`/`range()` pediram; sem eles, `[0, Infinity]`. */
  faixa: [number, number];
  /** Os `eq`. */
  filtros: Array<[string, unknown]>;
  /** Os `in`. */
  incluidos: Array<[string, unknown[]]>;
  /** As colunas de `.not(coluna, "is", null)`. */
  naoNulos: string[];
}

export interface BancoEmMemoria {
  /** Linhas por tabela. É função para o caso trocar a fixture depois de montar o cliente. */
  linhas: () => Record<string, Linha[]>;
  /** O erro que a leitura da tabela devolve (42P01 de módulo ausente, 57014…). */
  erro?: (tabela: string) => ErroDoBanco | null | undefined;
  aoLer?: (consulta: ConsultaExecutada) => void;
}

/** Valor de uma coluna ou de um caminho JSON (`->` devolve JSON, `->>` devolve texto). */
function valorDe(linha: Linha, caminho: string): unknown {
  const [coluna, ...passos] = caminho.split(/(->>?)/);
  let valor: unknown = linha[coluna!];
  for (let i = 0; i < passos.length; i += 2) {
    const [operador, chave] = [passos[i]!, passos[i + 1]!];
    valor = typeof valor === "object" && valor !== null ? (valor as Linha)[chave] : undefined;
    if (operador === "->>" && valor !== undefined && valor !== null) {
      valor = typeof valor === "object" ? JSON.stringify(valor) : String(valor);
    }
  }
  return valor ?? null;
}

function casa(linha: Linha, filtro: Filtro): boolean {
  switch (filtro.tipo) {
    case "eq":
      return valorDe(linha, filtro.coluna) === filtro.valor;
    case "in":
      return filtro.valores.includes(valorDe(linha, filtro.coluna) as Valor);
    case "nao_nulo":
      return valorDe(linha, filtro.coluna) !== null;
    case "ou":
      return filtro.termos.some(({ coluna, valor }) => {
        const lido = valorDe(linha, coluna);
        return lido !== null && String(lido) === valor;
      });
  }
}

/**
 * Números como números, também dentro de texto: `mine-99` vem antes de `mine-500`,
 * que é como as fixtures numeram os ids. Não é a ordem de texto do Postgres (que
 * compara caractere a caractere); em produção o `id` é uuid. Locale fixo, para o
 * resultado não mudar com a máquina.
 */
const COLACAO = new Intl.Collator("en", { numeric: true });

function comparar(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return COLACAO.compare(String(a), String(b));
}

function ordenar(linhas: Linha[], ordens: Ordem[]): Linha[] {
  return [...linhas].sort((a, b) => {
    for (const { coluna, crescente, nulosPrimeiro } of ordens) {
      const [x, y] = [valorDe(a, coluna), valorDe(b, coluna)];
      if (x === null && y === null) continue;
      if (x === null) return nulosPrimeiro ? -1 : 1;
      if (y === null) return nulosPrimeiro ? 1 : -1;
      const resultado = comparar(x, y);
      if (resultado !== 0) return crescente ? resultado : -resultado;
    }
    return 0;
  });
}

function resumir(plano: PlanoDaConsulta): ConsultaExecutada {
  const fim = plano.tamanho === undefined ? Infinity : plano.deslocamento + plano.tamanho - 1;
  return {
    tabela: plano.tabela,
    colunas: plano.selecao,
    ordens: plano.ordens.map((o) => o.coluna),
    faixa: [plano.deslocamento, fim],
    filtros: plano.filtros.flatMap((f) => (f.tipo === "eq" ? [[f.coluna, f.valor]] : [])),
    incluidos: plano.filtros.flatMap((f) => (f.tipo === "in" ? [[f.coluna, f.valores]] : [])),
    naoNulos: plano.filtros.flatMap((f) => (f.tipo === "nao_nulo" ? [f.coluna] : [])),
  };
}

/** O `createAdminClient()` falso sobre as linhas do caso. */
export function clienteEmMemoria(banco: BancoEmMemoria) {
  return clienteDoColetor(async (plano) => {
    banco.aoLer?.(resumir(plano));
    const erro = banco.erro?.(plano.tabela);
    if (erro) return { erro };

    const filtradas = (banco.linhas()[plano.tabela] ?? []).filter((linha) =>
      plano.filtros.every((filtro) => casa(linha, filtro)),
    );
    const pagina = ordenar(filtradas, plano.ordens).slice(
      plano.deslocamento,
      plano.tamanho === undefined ? undefined : plano.deslocamento + plano.tamanho,
    );
    return {
      total: filtradas.length,
      linhas: pagina.map((linha) =>
        Object.fromEntries(plano.colunas.map((c) => [c.nome, valorDe(linha, c.fonte)])),
      ),
    };
  });
}
