/**
 * O CLIENTE FALSO DO COLETOR — a superfície do PostgREST num lugar só (#5962).
 *
 * `lib/lgpd/export-collector.ts` é testado com clientes falsos: em memória
 * (`coletor-em-memoria.ts`) e sobre um Postgres real (`coletor-em-sql.ts`). Os
 * dois montam a consulta AQUI. Cada um só diz como responder a ela.
 *
 * Havia uma cópia deste construtor em dez arquivos. Um filtro novo no coletor
 * quebrava todas, e a cópia que não conhecia o filtro podia engoli-lo e
 * responder verde sobre uma consulta que o banco faria diferente.
 *
 * ESTRITO: o que não está nesta superfície LANÇA, dizendo o método e a forma
 * (`filtro não suportado: gte(created_at)`). Nada é ignorado em silêncio. O
 * coletor passou a usar algo novo? Acrescente aqui, com a semântica real, e nos
 * dois executores (o TypeScript cobra o `switch` dos filtros).
 */

export type Linha = Record<string, unknown>;
export type Valor = string | number | boolean;

/** O erro como o PostgREST o devolve no resultado (ele não lança). */
export interface ErroDoBanco {
  code?: string;
  message: string;
}

export type Filtro =
  | { tipo: "eq"; coluna: string; valor: Valor }
  | { tipo: "in"; coluna: string; valores: Valor[] }
  /** `.not(coluna, "is", null)` */
  | { tipo: "nao_nulo"; coluna: string }
  /** `.or("a.eq.x,b.eq.y")` — basta um termo casar. */
  | { tipo: "ou"; termos: Array<{ coluna: string; valor: string }> };

export interface Ordem {
  coluna: string;
  crescente: boolean;
  nulosPrimeiro: boolean;
}

/** Uma coluna do `select()`: `nome` é a chave do resultado, `fonte` é o que se lê. */
export interface Coluna {
  nome: string;
  fonte: string;
}

export interface PlanoDaConsulta {
  tabela: string;
  /** O texto passado a `select()`, como o coletor escreveu. */
  selecao: string;
  colunas: Coluna[];
  /** `{ count: "exact" }` */
  contar: boolean;
  /** `{ head: true }`: só a contagem, sem linhas. */
  cabeca: boolean;
  filtros: Filtro[];
  ordens: Ordem[];
  deslocamento: number;
  tamanho: number | undefined;
}

/** O que o executor devolve: as linhas da página (ou o erro) e o total antes dela. */
export interface RespostaDoExecutor {
  linhas?: Linha[];
  total?: number;
  erro?: ErroDoBanco;
}

export type Executor = (plano: PlanoDaConsulta) => Promise<RespostaDoExecutor>;

export interface Resultado {
  data: unknown;
  error: ErroDoBanco | null;
  count: number | null;
}

/**
 * Coluna simples ou caminho JSON (`payload->>appointment_id`, `metadata->a->>b`).
 * `->>` devolve texto, então só pode ser o último passo: não há o que navegar depois.
 */
const CAMINHO = /^[a-z_][a-z0-9_]*(?:->[a-z_][a-z0-9_]*)*(?:->>[a-z_][a-z0-9_]*)?$/;
const NOME = /^[a-z_][a-z0-9_]*$/;

/**
 * Chaves que as bibliotecas de teste sondam para descobrir o que um objeto é
 * (`await`, `toEqual`, `JSON.stringify`, formatação de falha). Não são chamadas
 * ao banco, e respondem `undefined` em vez de lançar.
 */
const SONDAGENS = new Set(["then", "toJSON", "asymmetricMatch", "$$typeof", "nodeType", "tagName"]);

function naoSuportado(forma: string): never {
  throw new Error(
    `filtro não suportado: ${forma} — a superfície do cliente falso do coletor mora em tests/helpers/consulta-do-coletor.ts`,
  );
}

/** O argumento como aparece na mensagem de recusa. Não lança, seja o que for. */
function descrever(arg: unknown): string {
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    // `bigint` e referência circular não viram JSON; sem protótipo, nem `String` serve.
    try {
      return String(arg);
    } catch {
      return Object.prototype.toString.call(arg);
    }
  }
}

/** Valor de uma opção na mensagem: texto vai entre aspas, para `"false"` não parecer `false`. */
function descreverOpcao(valor: unknown): string {
  return typeof valor === "string" ? `"${valor}"` : descrever(valor);
}

/**
 * Faz o acesso a um método que a superfície não tem virar um erro com nome, em
 * vez de `TypeError: x is not a function` — ou de passar em silêncio.
 */
function estrito<T extends object>(alvo: T): T {
  return new Proxy(alvo, {
    get(obj, prop, receptor) {
      if (typeof prop === "symbol" || prop in obj) return Reflect.get(obj, prop, receptor);
      if (SONDAGENS.has(prop)) return undefined;
      return (...args: unknown[]) =>
        naoSuportado(`${prop}(${args.length ? descrever(args[0]) : ""})`);
    },
  });
}

function exigirValor(valor: unknown, forma: string): Valor {
  if (typeof valor === "string" || typeof valor === "number" || typeof valor === "boolean") {
    return valor;
  }
  return naoSuportado(forma);
}

function exigirCaminho(coluna: unknown, metodo: string): string {
  if (typeof coluna === "string" && CAMINHO.test(coluna)) return coluna;
  return naoSuportado(`${metodo}(${descrever(coluna)})`);
}

/**
 * As chaves das opções de um modificador: próprias e herdadas, enumeráveis ou não.
 * Não chama getter — quem usa a opção a lê, uma vez só. `null` ou texto no lugar do
 * objeto não viram `TypeError` solto.
 */
function chavesDasOpcoes(opcoes: unknown, forma: (descricao: string) => string): string[] {
  if (typeof opcoes !== "object" || opcoes === null || Array.isArray(opcoes)) {
    return naoSuportado(forma(descrever(opcoes)));
  }
  const chaves: string[] = [];
  for (let o: object | null = opcoes; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    chaves.push(...Reflect.ownKeys(o).map(String));
  }
  return chaves;
}

/**
 * `apelido:fonte` ou só `fonte`. Sem apelido, um caminho JSON volta com o nome da
 * última chave (`a->b->>c` → `c`), como no PostgREST.
 */
function lerSelecao(selecao: unknown): Coluna[] {
  if (typeof selecao !== "string" || selecao.trim() === "") {
    return naoSuportado(`select(${descrever(selecao)})`);
  }
  return selecao.split(",").map((parte) => {
    const pedacos = parte.trim().split(":");
    const fonte = pedacos.at(-1)!;
    const nome = pedacos.length > 1 ? pedacos[0]! : fonte.split(/->>?/).at(-1)!;
    if (pedacos.length > 2 || !NOME.test(nome) || !CAMINHO.test(fonte)) {
      return naoSuportado(`select(${parte.trim()})`);
    }
    return { nome, fonte };
  });
}

/**
 * A consulta que o coletor encadeia. Executa só no `await` ou no `maybeSingle`.
 * Não há `single()`: o coletor não o usa, e chamá-lo lança.
 */
export class ConsultaDoColetor implements PromiseLike<Resultado> {
  // Todos os campos nascem atribuídos: o `estrito` trata como método desconhecido
  // o que o objeto não tem, e um campo sem inicializador pode não existir nele.
  private selecao: string | undefined = undefined;
  private colunas: Coluna[] = [];
  private contar = false;
  private cabeca = false;
  private readonly filtros: Filtro[] = [];
  private readonly ordens: Ordem[] = [];
  private deslocamento = 0;
  private tamanho: number | undefined = undefined;

  constructor(
    private readonly tabela: string,
    private readonly executor: Executor,
  ) {
    // `typeof` antes da regex: um objeto com `toString` passaria por ela e seria interpolado.
    if (typeof tabela !== "string" || !NOME.test(tabela)) {
      naoSuportado(`from(${descrever(tabela)})`);
    }
  }

  select(colunas: string, opcoes: { count?: "exact"; head?: boolean } = {}): this {
    if (this.selecao !== undefined) {
      naoSuportado(`select(${descrever(colunas)}) chamado duas vezes`);
    }
    const forma = (opcao: string) => `select(${descrever(colunas)}, ${opcao})`;
    for (const chave of chavesDasOpcoes(opcoes, forma)) {
      if (chave !== "count" && chave !== "head") naoSuportado(`select(opção ${chave})`);
    }
    const { count, head } = opcoes; // lidas uma vez, como no `order`
    if (count !== undefined && count !== "exact") {
      naoSuportado(`select(opção count=${descreverOpcao(count)})`);
    }
    if (head !== undefined && typeof head !== "boolean") {
      naoSuportado(`select(opção head=${descreverOpcao(head)})`);
    }
    this.colunas = lerSelecao(colunas);
    this.selecao = colunas;
    this.contar = count === "exact";
    this.cabeca = head === true;
    return this;
  }

  eq(coluna: string, valor: unknown): this {
    const caminho = exigirCaminho(coluna, "eq");
    this.filtros.push({
      tipo: "eq",
      coluna: caminho,
      valor: exigirValor(valor, `eq(${caminho}, ${descrever(valor)})`),
    });
    return this;
  }

  in(coluna: string, valores: readonly unknown[]): this {
    const caminho = exigirCaminho(coluna, "in");
    if (!Array.isArray(valores)) naoSuportado(`in(${caminho}, ${descrever(valores)})`);
    this.filtros.push({
      tipo: "in",
      coluna: caminho,
      valores: valores.map((v) => exigirValor(v, `in(${caminho}, ${descrever(v)})`)),
    });
    return this;
  }

  /** Só `.not(coluna, "is", null)`, o "não é nulo" do PostgREST. */
  not(coluna: string, operador: string, valor: unknown): this {
    const caminho = exigirCaminho(coluna, "not");
    if (operador !== "is" || valor !== null) {
      naoSuportado(`not(${caminho}, ${descrever(operador)})`);
    }
    this.filtros.push({ tipo: "nao_nulo", coluna: caminho });
    return this;
  }

  /** Só termos `coluna.eq.valor` separados por vírgula. */
  or(expressao: string, ...resto: unknown[]): this {
    if (typeof expressao !== "string") naoSuportado(`or(${descrever(expressao)})`);
    if (resto.length > 0) naoSuportado(`or(${expressao}, ${descrever(resto[0])})`);
    const termos = expressao.split(",").map((termo) => {
      const casado = /^([a-z_][a-z0-9_>-]*)\.eq\.([^()"]+)$/.exec(termo);
      if (!casado || !CAMINHO.test(casado[1]!)) return naoSuportado(`or(${expressao})`);
      return { coluna: casado[1]!, valor: casado[2]! };
    });
    this.filtros.push({ tipo: "ou", termos });
    return this;
  }

  /** Sem `nullsFirst`, vale o padrão do Postgres: nulos no fim em `asc`, no começo em `desc`. */
  order(coluna: string, opcoes: { ascending?: boolean; nullsFirst?: boolean } = {}): this {
    const caminho = exigirCaminho(coluna, "order");
    const forma = (opcao: string) => `order(${caminho}, ${opcao})`;
    for (const chave of chavesDasOpcoes(opcoes, forma)) {
      if (chave !== "ascending" && chave !== "nullsFirst") naoSuportado(forma(chave));
    }
    // Cada opção é lida UMA vez: o que se valida é o que vai para o comando. Um getter que
    // muda de resposta, ou uma propriedade herdada ou oculta, não escapa da validação.
    const { ascending, nullsFirst } = opcoes;
    for (const [nome, valor] of [
      ["ascending", ascending],
      ["nullsFirst", nullsFirst],
    ] as const) {
      // `"false"` é verdadeiro em JavaScript: um texto aqui mudaria a ordem calado.
      if (valor !== undefined && typeof valor !== "boolean") {
        naoSuportado(forma(`${nome}=${descreverOpcao(valor)}`));
      }
    }
    const crescente = ascending !== false;
    this.ordens.push({ coluna: caminho, crescente, nulosPrimeiro: nullsFirst ?? !crescente });
    return this;
  }

  limit(quantos: number, ...resto: unknown[]): this {
    if (!Number.isSafeInteger(quantos) || quantos < 0 || resto.length > 0) {
      naoSuportado(`limit(${descrever(quantos)})`);
    }
    this.tamanho = quantos;
    return this;
  }

  range(de: number, ate: number, ...resto: unknown[]): this {
    // Os dois extremos E o tamanho calculado têm de caber num inteiro seguro.
    const valido =
      Number.isSafeInteger(de) &&
      Number.isSafeInteger(ate) &&
      de >= 0 &&
      ate >= de &&
      Number.isSafeInteger(ate - de + 1) &&
      resto.length === 0;
    if (!valido) naoSuportado(`range(${descrever(de)}, ${descrever(ate)})`);
    this.deslocamento = de;
    this.tamanho = ate - de + 1;
    return this;
  }

  maybeSingle(): Promise<Resultado> {
    return this.executar("talvez");
  }

  then<A = Resultado, B = never>(
    aoResolver?: ((valor: Resultado) => A | PromiseLike<A>) | null,
    aoRejeitar?: ((motivo: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.executar("lista").then(aoResolver, aoRejeitar);
  }

  private async executar(modo: "lista" | "talvez"): Promise<Resultado> {
    if (this.selecao === undefined) naoSuportado(`${this.tabela}: execução sem select()`);
    const resposta = await this.executor({
      tabela: this.tabela,
      selecao: this.selecao,
      colunas: this.colunas,
      contar: this.contar,
      cabeca: this.cabeca,
      filtros: this.filtros,
      ordens: this.ordens,
      deslocamento: this.deslocamento,
      tamanho: this.tamanho,
    });
    if (resposta.erro) return { data: null, error: resposta.erro, count: null };
    const count = this.contar ? (resposta.total ?? 0) : null;
    if (this.cabeca) return { data: null, error: null, count };
    const linhas = resposta.linhas ?? [];
    if (modo === "lista") return { data: linhas, error: null, count };
    // `maybeSingle` aceita nenhuma linha; mais de uma é erro, como no PostgREST.
    if (linhas.length > 1) {
      return {
        data: null,
        error: {
          code: "PGRST116",
          message: "JSON object requested, multiple (or no) rows returned",
        },
        count: null,
      };
    }
    return { data: linhas[0] ?? null, error: null, count };
  }
}

/** Uma função do banco, chamada como `rpc(nome, argumentos)`. */
export type Funcao = (nome: string, argumentos: Record<string, unknown>) => Promise<{ data: unknown; error: ErroDoBanco | null }>;

/** O `createAdminClient()` falso: `from()` e, para quem a informa, `rpc()`. O resto (`storage`…) lança. */
export function clienteDoColetor(executor: Executor, rpc?: Funcao) {
  return estrito({
    ...(rpc && { rpc }),
    from: (tabela: string) => estrito(new ConsultaDoColetor(tabela, executor)),
  });
}
