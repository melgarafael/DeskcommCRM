/**
 * Um `SupabaseClient` de MENTIRA, feito de `pg` de VERDADE.
 *
 * ═══ POR QUE ISTO EXISTE ═══
 *
 * `pnpm test:db` sobe Postgres puro, **sem PostgREST** — de propósito
 * (`vitest.db.config.ts` aponta `NEXT_PUBLIC_SUPABASE_URL` para uma porta
 * inalcançável). Então código que fala `supabase.from(...)` não tinha como ser
 * exercitado ali: só dava para reescrever a consulta em SQL ao lado e conferir
 * que o banco se defende — o que prova o BANCO, nunca o CÓDIGO.
 *
 * Aqui a decisão do código roda de verdade: quais filtros ele aplica, em que
 * ordem, o que faz com o que volta. O que muda é só o transporte.
 *
 * ═══ O QUE ELE NÃO REPRODUZ (declarado, não estimado) ═══
 *
 * 1. **RLS.** `pg` conecta como `postgres` e passa por cima. Isolamento entre
 *    organizações é medido pelos invariantes que usam papel restrito — não aqui.
 * 2. **Rede.** Timeout, retry e erro de transporte não existem neste caminho.
 * 3. **A superfície inteira do PostgREST.** Só o que está implementado abaixo:
 *    `select/insert` com `eq`, `or`, `order`, `limit`, `maybeSingle`, `single` e
 *    embed to-one (`alias:coluna_fk(colunas)`, e o reverso 1:1 `tabela(colunas)`,
 *    traduzidos para subquery). Um
 *    método não implementado **estoura** em vez de ser ignorado em silêncio —
 *    ver `naoImplementado`. Silêncio aqui viraria teste verde medindo nada.
 *
 * ═══ E SE ELE MENTIR? ═══
 *
 * Um adaptador que ignorasse um `.eq()` deixaria o teste passar pelo motivo
 * errado. Por isso `tests/invariants/pg-como-supabase.test.ts` sabota o próprio
 * adaptador: filtro que não filtra, ordem que não ordena e `maybeSingle` com
 * duas linhas têm caso próprio. O instrumento é medido antes de medir.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

interface ErroPg {
  message: string;
  code?: string;
}

export interface RespostaFalsa<T> {
  data: T | null;
  error: ErroPg | null;
  count?: number | null;
}

function naoImplementado(metodo: string): never {
  throw new Error(
    `[pg-como-supabase] '${metodo}' não está implementado. ` +
      "Implemente-o (com caso no teste do adaptador) em vez de contornar — " +
      "método ausente que devolvesse vazio faria o teste passar medindo nada.",
  );
}

function erroDe(e: unknown): ErroPg {
  const bruto = e as { message?: string; code?: string };
  return { message: bruto?.message ?? String(e), code: bruto?.code };
}

/**
 * `is null|true|false` — o `is` não aceita placeholder: a gramática do SQL exige
 * a palavra depois do operador, e `x is $1` é erro de sintaxe.
 */
function literalDeIs(valor: unknown): string {
  if (valor === null || valor === undefined) return "null";
  if (valor === true) return "true";
  if (valor === false) return "false";
  return naoImplementado(`is(${JSON.stringify(valor)})`);
}

/**
 * `(read,delivered)` — a lista que o PostgREST manda em `.not(col, "in", ...)`.
 *
 * As aspas duplas protegem vírgula DENTRO do valor, então o corte passa pelo
 * `fatiarNoTopo` em vez de um `split(",")` cru.
 */
function listaDoPostgrest(bruto: unknown): string[] {
  if (Array.isArray(bruto)) return bruto.map((x) => String(x));
  const texto = String(bruto ?? "").trim();
  const dentro = texto.startsWith("(") && texto.endsWith(")") ? texto.slice(1, -1) : texto;
  if (dentro.trim() === "") return [];
  return fatiarNoTopo(dentro).map((v) => v.trim().replace(/^"(.*)"$/, "$1"));
}

/**
 * Coluna do PostgREST: nome simples ou caminho JSON (`metadata->a->>b`).
 *
 * Nasceu pelo #5925, que lê e trava a pausa por `metadata->ia_retomada->>em`.
 * O PostgREST aceita o caminho; aqui ele virava UM identificador entre aspas,
 * e o Postgres respondia `column ... does not exist`. Chave só de dígitos é
 * índice de array, como no PostgREST (`->>0`).
 */
function colunaSql(coluna: string): string {
  const [base, ...resto] = coluna.trim().split(/(->>?)/);
  let sql = `"${base}"`;
  for (let i = 0; i < resto.length; i += 2) {
    const chave = resto[i + 1] ?? "";
    if (!/^[A-Za-z0-9_]+$/.test(chave)) return naoImplementado(`caminho JSON '${coluna}'`);
    sql += `${resto[i]}${/^\d+$/.test(chave) ? chave : `'${chave}'`}`;
  }
  return sql;
}

/**
 * Colunas calculadas do PostgREST — funções `f(tabela)` (migrations 9765, 9798 e 9804) que
 * não existem como coluna física. O PostgREST as expõe como coluna e aceita
 * `.eq("contato_pessoal", false)`; aqui é preciso emitir a chamada da função
 * sobre a linha, senão o Postgres responde "column ... does not exist".
 * Chave = tabela; valor = nomes das funções (iguais ao nome da coluna).
 */
const COLUNAS_CALCULADAS: Readonly<Record<string, ReadonlySet<string>>> = {
  conversations: new Set(["contato_pessoal", "contato_dono_pessoal"]),
  crm_leads: new Set(["contato_pessoal"]),
  voice_calls: new Set(["contato_pessoal"]),
  crm_proposals: new Set(["contato_pessoal"]),
  crm_tasks: new Set(["contato_pessoal"]),
  demandas: new Set(["contato_pessoal"]),
  followup_enrollments: new Set(["contato_pessoal"]),
  cron_jobs: new Set(["contato_pessoal"]),
  crm_lead_activities: new Set(["contato_pessoal"]),
  people: new Set(["contato_pessoal"]),
};

function nomeBaseDaColuna(coluna: string): string {
  return coluna.trim().split(/(->>?)/)[0]!;
}

/**
 * Item de projeção — `coluna`, `alias:coluna` ou `alias:metadata->a->>b`.
 * Sem alias, o caminho JSON se chama pela última chave, como no PostgREST.
 */
function itemDeProjecaoSql(pedaco: string): string {
  const m = /^\s*(?:([A-Za-z0-9_]+)\s*:)?\s*(.+?)\s*$/.exec(pedaco)!;
  const caminho = m[2]!;
  const nome = m[1] ?? caminho.split(/->>?/).pop()!;
  return nome === caminho ? colunaSql(caminho) : `${colunaSql(caminho)} as "${nome}"`;
}

/** Aspas em cada coluna: `slug`, `position` e afins são palavras vivas no SQL. */
function colunasSql(colunas: string): string {
  if (colunas.trim() === "*") return "*";
  return fatiarNoTopo(colunas)
    .map(itemDeProjecaoSql)
    .join(", ");
}

/**
 * Fatia por vírgula **de topo** — a que está fora de parênteses.
 *
 * `"id, contacts:contact_id(a, b)"` tem três vírgulas e só DUAS colunas. Um
 * `split(",")` cru quebraria o embed no meio e pediria ao Postgres uma coluna
 * chamada `contacts:contact_id(a`.
 */
function fatiarNoTopo(lista: string): string[] {
  const partes: string[] = [];
  let profundidade = 0;
  let atual = "";
  for (const ch of lista) {
    if (ch === "(") profundidade += 1;
    if (ch === ")") profundidade -= 1;
    if (ch === "," && profundidade === 0) {
      partes.push(atual);
      atual = "";
      continue;
    }
    atual += ch;
  }
  if (atual.trim() !== "") partes.push(atual);
  return partes;
}

/**
 * EMBED do PostgREST — `alias:coluna_fk(colunas)`.
 *
 * Nasceu porque `sendMessageHandler` (a ÚNICA porta de saída de mensagem do
 * produto) lê a conversa com dois embeds — `contacts:contact_id(...)` e
 * `channel_sessions:channel_session_id(...)`. Sem tradução, esse select
 * ESTOURAVA no adaptador, e qualquer invariante sobre o caminho de envio
 * morria num 500 genérico em vez de medir a decisão do handler.
 *
 * A tabela do embed é o ALIAS. É a convenção que o repo inteiro usa (o alias
 * nomeia a tabela referenciada), e o custo de errar é barulhento — `relation
 * "x" does not exist` — nunca silencioso.
 *
 * Zero linhas vira `null`, como o PostgREST devolve para um embed to-one sem
 * correspondente. É o caso real de conversa sem canal.
 */
interface Embed {
  alias: string;
  /** `null` = embed REVERSO: a FK mora na tabela embutida e aponta para a externa. */
  colunaFk: string | null;
  colunas: string;
  /** `alias:tabela!restricao(colunas)`: a FK dita pelo nome, com alias livre. */
  porNome?: { tabela: string; restricao: string };
}

function lerEmbed(pedaco: string): Embed | null {
  // `!inner` só tira a linha sem correspondente: quem filtra pela embutida (`alias.coluna`) já a perde no `where`.
  const m = /^\s*([A-Za-z0-9_]+)\s*:\s*([A-Za-z0-9_]+)(?:!inner)?\s*\(([^]*)\)\s*$/.exec(pedaco);
  if (m) return { alias: m[1]!, colunaFk: m[2]!, colunas: m[3]! };
  const n = /^\s*([A-Za-z0-9_]+)\s*:\s*([A-Za-z0-9_]+)!([A-Za-z0-9_]+)\s*\(([^]*)\)\s*$/.exec(pedaco);
  if (n) return { alias: n[1]!, colunaFk: null, colunas: n[4]!, porNome: { tabela: n[2]!, restricao: n[3]! } };
  // `crm_lead_scores(ai_probability)` lido a partir de `crm_leads`: a tabela
  // embutida é a dona da FK. O PostgREST acha a coluna pelo catálogo; aqui
  // também (`fksReversas`), e o embed só é to-one quando essa coluna é única.
  const r = /^\s*([A-Za-z0-9_]+)\s*\(([^]*)\)\s*$/.exec(pedaco);
  return r ? { alias: r[1]!, colunaFk: null, colunas: r[2]! } : null;
}

function embedSql(e: Embed, aliasExterno: string, fkReversa: ReadonlyMap<string, string>): string {
  const cols = fatiarNoTopo(e.colunas)
    .map((c) => `"${c.trim()}"`)
    .join(", ");
  if (e.porNome) {
    const { tabela, restricao } = e.porNome;
    const local = fkReversa.get(restricao) ?? naoImplementado(`embed por FK que não existe ou não aponta para id: ${restricao}`);
    return `(select to_jsonb(emb) from (select ${cols} from public."${tabela}" where "id" = ${aliasExterno}."${local}") emb) as "${e.alias}"`;
  }
  const onde =
    e.colunaFk === null
      ? `"${fkReversa.get(e.alias) ?? naoImplementado(`embed reverso sem FK única: ${e.alias}`)}" = ${aliasExterno}."id"`
      : `"id" = ${aliasExterno}."${e.colunaFk}"`;
  return `(select to_jsonb(emb) from (select ${cols} from public."${e.alias}" where ${onde}) emb) as "${e.alias}"`;
}

/**
 * A coluna de FK de cada embed reverso, lida do catálogo. Só serve FK de uma
 * coluna ÚNICA (PK ou unique) — é o que faz o PostgREST devolver objeto, não lista.
 */
async function fksReversas(pool: pg.Pool, tabela: string, colunas: string): Promise<Map<string, string>> {
  const mapa = new Map<string, string>();
  if (colunas.trim() === "*") return mapa;
  for (const pedaco of fatiarNoTopo(colunas)) {
    const e = lerEmbed(pedaco);
    if (!e || e.colunaFk !== null) continue;
    if (e.porNome) {
      // Da FK composta, a coluna que aponta para `id`: as outras são a organização.
      const { rows } = await pool.query<{ coluna: string }>(
        `select l.attname as coluna
           from pg_constraint c
           cross join lateral unnest(c.conkey, c.confkey) as par(daqui, dela)
           join pg_attribute l on l.attrelid = c.conrelid and l.attnum = par.daqui
           join pg_attribute r on r.attrelid = c.confrelid and r.attnum = par.dela
          where c.contype = 'f' and c.conname = $1 and r.attname = 'id'
            and c.conrelid = ('public.' || quote_ident($2))::regclass
            and c.confrelid = ('public.' || quote_ident($3))::regclass`,
        [e.porNome.restricao, tabela, e.porNome.tabela],
      );
      if (rows.length === 1) mapa.set(e.porNome.restricao, rows[0]!.coluna);
      continue;
    }
    const { rows } = await pool.query<{ coluna: string }>(
      `select a.attname as coluna
         from pg_constraint c
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.contype = 'f' and array_length(c.conkey, 1) = 1
          and c.conrelid = ('public.' || quote_ident($1))::regclass
          and c.confrelid = ('public.' || quote_ident($2))::regclass
          and exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indisunique
                        and i.indnatts = 1 and i.indkey[0] = c.conkey[1])`,
      [e.alias, tabela],
    );
    if (rows.length === 1) mapa.set(e.alias, rows[0]!.coluna);
  }
  return mapa;
}

/**
 * Projeção do `select`, já com os embeds e as colunas calculadas traduzidos. Devolve
 * também se houve um dos dois: quando há, o FROM precisa de alias para a subquery poder apontar para
 * a coluna de FK da linha externa.
 */
function projecaoSql(
  colunas: string,
  aliasExterno: string,
  fkReversa: ReadonlyMap<string, string>,
  calculadas: ReadonlySet<string> = new Set(),
): { sql: string; temEmbed: boolean } {
  if (colunas.trim() === "*") return { sql: "*", temEmbed: false };
  let temEmbed = false;
  const sql = fatiarNoTopo(colunas)
    .map((pedaco) => {
      const embed = lerEmbed(pedaco);
      const calculada = pedaco.trim();
      if (!embed && !calculadas.has(calculada)) return itemDeProjecaoSql(pedaco);
      temEmbed = true;
      if (!embed) return `public.${calculada}(${aliasExterno}) as "${calculada}"`;
      return embedSql(embed, aliasExterno, fkReversa);
    })
    .join(", ");
  return { sql, temEmbed };
}

/** Forma temporal usada pelos claims antigos: a condição continua no SQL. */
function ouTemporal(expressao: string): { coluna: string; operador: string; valor: string } {
  const m = /^([a-z_][a-z0-9_]*)\.is\.null,\1\.(lt|lte)\.(.+)$/.exec(expressao);
  if (!m) return naoImplementado(`or(${expressao})`);
  return { coluna: m[1]!, operador: m[2] === "lt" ? "<" : "<=", valor: m[3]! };
}

/**
 * Limites que o PostgREST impõe e o Postgres direto não: `maxLinhas` é o teto
 * de linhas por resposta (`db-max-rows`, 1000 no Supabase), que corta EM
 * SILÊNCIO; `maxItensNoIn` aproxima o limite de tamanho da URL, que um `.in()`
 * longo estoura. Sem eles, código que esquece de paginar passa no teste.
 * Opcionais: quem não pede mede como antes.
 */
export interface LimitesDoPostgrest {
  maxLinhas?: number;
  maxItensNoIn?: number;
}

class ConsultaPg<T> implements PromiseLike<RespostaFalsa<T[]>> {
  /** [operador, coluna, valor] — o operador entra porque `.lt`/`.gt` existem. */
  private filtros: Array<[string, string, unknown]> = [];
  private ordem: { coluna: string; asc: boolean } | null = null;
  private teto: number | null = null;
  /** Uma cláusula por `.or()` — o PostgREST conjunta chamadas seguidas com AND. */
  private ous: Array<ReturnType<typeof ouTemporal>> = [];
  private fkReversa: ReadonlyMap<string, string> = new Map();

  constructor(
    private readonly pool: pg.Pool,
    private readonly tabela: string,
    private readonly colunas: string,
    private readonly opcoes?: { count?: "exact"; head?: boolean },
    private readonly limites: LimitesDoPostgrest = {},
  ) {}

  eq(coluna: string, valor: unknown): this {
    this.filtros.push(["=", coluna, valor]);
    return this;
  }

  or(expressao: string): this { this.ous.push(ouTemporal(expressao)); return this; }

  /**
   * `is` — a coluna contra `null`/`true`/`false`.
   *
   * Nasceu sob pressão do ingest do Zernio, que escreve o telefone do contato
   * só quando ele está vazio (`contacts.phone_number is null`)
   * e resolve número interno de aviso por `.is("phone_number", null)`.
   * Um `is` que não filtrasse deixaria o teste afirmar coisa que não mediu.
   */
  is(coluna: string, valor: unknown): this {
    this.filtros.push(["is", coluna, valor]);
    return this;
  }

  /**
   * `.not(coluna, operador, valor)` — a negação do PostgREST é textual, no
   * terceiro argumento (`(read,delivered)`), não um método próprio por operador.
   */
  not(coluna: string, operador: string, valor: unknown): this {
    if (operador === "in") {
      this.filtros.push(["not = any", coluna, listaDoPostgrest(valor)]);
      return this;
    }
    if (operador === "eq") {
      this.filtros.push(["<>", coluna, valor]);
      return this;
    }
    // `.not(col, "cs", {...})` — negação de `@>` em JSONB, como o PostgREST
    // faz para "não contém este par". Nasceu com a recusa de LGPD (#6741):
    // o where do update precisa rejeitar `{"aprovacao_manual": true}` sem
    // descartar o payload que não tem a chave (que o `<>` descartaria por
    // causa do nulo).
    if (operador === "cs") {
      this.filtros.push(["not @>", coluna, typeof valor === "string" ? valor : JSON.stringify(valor)]);
      return this;
    }
    // `.not(col, "is", null)` — nasceu pela cascata de LGPD (0497), que só
    // apaga a transcrição de mensagem que AINDA a tem. Um `is not` que não
    // filtrasse faria a varredura parecer idempotente sem ser.
    if (operador === "is") {
      this.filtros.push(["is not", coluna, valor]);
      return this;
    }
    return naoImplementado(`not(${operador})`);
  }

  /**
   * `<` e `>` — nasceram porque `vencePropostasDeDado` os usa e o adaptador
   * ESTOUROU ao ser chamado. Terceira vez que o `naoImplementado` paga o
   * próprio custo: devolver vazio teria deixado 7 casos verdes medindo nada.
   */
  lt(coluna: string, valor: unknown): this {
    this.filtros.push(["<", coluna, valor]);
    return this;
  }

  gt(coluna: string, valor: unknown): this {
    this.filtros.push([">", coluna, valor]);
    return this;
  }

  /**
   * `>=` e `<=` — QUARTA vez que o `naoImplementado` se paga. Nasceram porque
   * `horariosLivresDaOrg` (consulta.ts:209) filtra as exceções de jornada por
   * intervalo de datas, e o adaptador ESTOUROU no primeiro invariante que
   * exercitou o handler de marcar.
   *
   * E o estouro veio no CONTROLE POSITIVO do teste, não no caso principal: o
   * caso "não marca para o contato de outra org" teria passado por o handler
   * não marcar NADA. Adaptador que devolve vazio em vez de estourar teria
   * transformado um gate de isolamento em decoração.
   */
  gte(coluna: string, valor: unknown): this {
    this.filtros.push([">=", coluna, valor]);
    return this;
  }

  lte(coluna: string, valor: unknown): this {
    this.filtros.push(["<=", coluna, valor]);
    return this;
  }

  order(coluna: string, opts?: { ascending?: boolean }): this {
    this.ordem = { coluna, asc: opts?.ascending !== false };
    return this;
  }

  limit(n: number): this {
    this.teto = n;
    return this;
  }

  /**
   * `in` — QUINTA vez que o `naoImplementado` se paga, e desta vez o estouro
   * veio de um PR de contribuidor: a cascata de LGPD passou a cancelar a régua
   * do contato anonimizado com `.in("status", STATUS_DA_REGUA_VIVA)`
   * (`lib/lgpd/cascata.ts:221`), e o invariante que exercita a anonimização
   * estourou aqui em vez de ficar verde.
   *
   * O que teria acontecido com um `in` que devolvesse vazio: "nenhuma régua
   * viva" é o desfecho natural de uma lista vazia, então o teste passaria
   * afirmando que a cascata cancelou a régua — sem ela ter cancelado nada.
   *
   * `= any($n)` e não `in ($1,$2,…)` porque a lista é um parâmetro só: número
   * variável de placeholders reabriria a porta de montar SQL por concatenação.
   */
  in(coluna: string, valores: readonly unknown[]): this {
    this.filtros.push(["= any", coluna, [...valores]]);
    return this;
  }

  /**
   * `neq` na LEITURA — nasceu pelo #6717: `organizacoesQueTiveramALoja` exclui
   * a organização que tem a loja hoje. Como no PostgREST, `<>` descarta a linha
   * com a coluna nula.
   */
  neq(coluna: string, valor: unknown): this {
    this.filtros.push(["<>", coluna, valor]);
    return this;
  }

  private montar(contagem = false): { texto: string; valores: unknown[] } {
    const valores: unknown[] = [];
    const projecao = projecaoSql(this.colunas, "linha", this.fkReversa, COLUNAS_CALCULADAS[this.tabela]);
    // Coluna calculada é função f(linha): precisa do alias da linha.
    const temCalculada = this.filtros.some(
      ([, c]) => COLUNAS_CALCULADAS[this.tabela]?.has(nomeBaseDaColuna(c)) ?? false,
    );
    const aliasLinha = projecao.temEmbed || temCalculada;
    const referenciaLinha = aliasLinha ? "linha" : `public."${this.tabela}"`;
    const colunaRef = (c: string): string => {
      const base = nomeBaseDaColuna(c);
      if (COLUNAS_CALCULADAS[this.tabela]?.has(base)) return `public.${base}(${referenciaLinha})`;
      // `organizations.status`: filtro na embutida por `alias:coluna_fk!inner(...)`.
      const [alias, coluna] = c.split(".");
      const embed = coluna ? fatiarNoTopo(this.colunas).map(lerEmbed).find((e) => e?.colunaFk && e.alias === alias) : null;
      if (embed) return `(select "${coluna}" from public."${alias}" where "id" = linha."${embed.colunaFk}")`;
      return colunaSql(c);
    };
    const onde = this.filtros.map(([op, c, v]) => {
      // `is` não gasta placeholder: a palavra entra inline.
      if (op === "is") return `${colunaRef(c)} is ${literalDeIs(v)}`;
      if (op === "is not") return `${colunaRef(c)} is not ${literalDeIs(v)}`;
      valores.push(v);
      // `= any` recebe o array inteiro num placeholder só; os demais operadores
      // são infixos comuns.
      if (op === "not @>") return `not (${colunaRef(c)} @> $${valores.length}::jsonb)`;
      if (op === "= any") return `${colunaRef(c)} = any($${valores.length})`;
      if (op === "not = any") return `not (${colunaRef(c)} = any($${valores.length}))`;
      return `${colunaRef(c)} ${op} $${valores.length}`;
    });
    for (const ou of this.ous) {
      valores.push(ou.valor);
      onde.push(`("${ou.coluna}" is null or "${ou.coluna}" ${ou.operador} $${valores.length})`);
    }
    let texto = `select ${contagem ? "count(*)::int as quantidade" : projecao.sql} from public."${this.tabela}"`;
    // O alias entra com embed (subquery aponta para a FK da linha externa) ou
    // quando um filtro usa coluna calculada f(linha).
    if (aliasLinha) texto += " linha";
    if (onde.length > 0) texto += ` where ${onde.join(" and ")}`;
    if (this.ordem && !contagem) texto += ` order by "${this.ordem.coluna}" ${this.ordem.asc ? "asc" : "desc"}`;
    const teto = Math.min(this.teto ?? Infinity, this.limites.maxLinhas ?? Infinity);
    if (Number.isFinite(teto) && !contagem) texto += ` limit ${teto}`;
    return { texto, valores };
  }

  private async linhas(): Promise<{ rows: T[]; error: ErroPg | null }> {
    const maxIn = this.limites.maxItensNoIn;
    if (maxIn !== undefined && this.filtros.some(([op, , v]) => op.endsWith("= any") && (v as unknown[]).length > maxIn)) {
      return { rows: [], error: { message: "URI Too Long", code: "414" } };
    }
    this.fkReversa = await fksReversas(this.pool, this.tabela, this.colunas);
    const { texto, valores } = this.montar();
    try {
      const r = await this.pool.query(texto, valores);
      return { rows: r.rows as T[], error: null };
    } catch (e) {
      return { rows: [], error: erroDe(e) };
    }
  }

  /** Zero linhas → `data: null` SEM erro. Mais de uma → ERRO, como o PostgREST. */
  async maybeSingle(): Promise<RespostaFalsa<T>> {
    const { rows, error } = await this.linhas();
    if (error) return { data: null, error };
    if (rows.length > 1) {
      return {
        data: null,
        error: { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" },
      };
    }
    return { data: rows[0] ?? null, error: null };
  }

  /** Exige exatamente uma. Zero também é erro — a diferença para `maybeSingle`. */
  async single(): Promise<RespostaFalsa<T>> {
    const { rows, error } = await this.linhas();
    if (error) return { data: null, error };
    if (rows.length !== 1) {
      return {
        data: null,
        error: { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" },
      };
    }
    return { data: rows[0]!, error: null };
  }

  then<R1 = RespostaFalsa<T[]>, R2 = never>(
    aoResolver?: ((v: RespostaFalsa<T[]>) => R1 | PromiseLike<R1>) | null,
    aoRejeitar?: ((r: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    const executar = async (): Promise<RespostaFalsa<T[]>> => {
      try {
        let count: number | undefined;
        if (this.opcoes?.count === "exact") {
          this.fkReversa = await fksReversas(this.pool, this.tabela, this.colunas);
          const q = this.montar(true);
          const result = await this.pool.query(q.texto, q.valores);
          count = Number(result.rows[0]?.quantidade);
          if (!Number.isFinite(count)) throw new Error("pg_como_supabase_count_invalid");
          if (this.opcoes.head) return { data: null, error: null, count };
        }
        const { rows, error } = await this.linhas();
        return { data: error ? null : rows, error, ...(count === undefined ? {} : { count }) };
      } catch (error) { return { data: null, error: erroDe(error), count: null }; }
    };
    return executar().then(aoResolver, aoRejeitar);
  }
}

/** O driver pg codifica [] como array SQL. Só colunas JSON recebem JSON.stringify. */
async function valoresDeEscrita(pool: pg.Pool, tabela: string, linha: Record<string, unknown>): Promise<unknown[]> {
  const chaves = Object.keys(linha);
  const arrays = chaves.filter((k) => Array.isArray(linha[k]));
  const json = new Set<string>();
  if (arrays.length > 0) {
    const tipos = await pool.query<{ attname: string }>(
      `select a.attname from pg_attribute a join pg_class c on c.oid=a.attrelid
       join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=$1
       and a.attname=any($2::text[]) and a.atttypid in ('json'::regtype,'jsonb'::regtype) and not a.attisdropped`,
      [tabela, arrays],
    );
    for (const r of tipos.rows) json.add(r.attname);
  }
  return chaves.map((k) => {
    const v = linha[k];
    return v !== null && typeof v === "object" && (!Array.isArray(v) || json.has(k)) ? JSON.stringify(v) : v;
  });
}

/**
 * `upsert(linha, { onConflict })` como o PostgREST faz com `merge-duplicates`:
 * na colisão, atualiza SÓ as colunas que vieram na linha; as demais ficam.
 * Nasceu pelo worker de pedidos da Nuvemshop. Sem `onConflict` o PostgREST usa
 * a chave primária; isso, e `ignoreDuplicates`, ainda não estão aqui.
 */
function noConflito(conflito: readonly string[], chaves: readonly string[]): string {
  const valida = (c: string) => (/^[a-z_][a-z0-9_]*$/.test(c) ? `"${c}"` : naoImplementado(`onConflict '${c}'`));
  const alvo = conflito.map(valida).join(", ");
  const resto = chaves.filter((k) => !conflito.includes(k)).map((k) => `${valida(k)} = excluded.${valida(k)}`);
  return resto.length > 0 ? ` on conflict (${alvo}) do update set ${resto.join(", ")}` : ` on conflict (${alvo}) do nothing`;
}

class InsercaoPg<T> implements PromiseLike<RespostaFalsa<null>> {
  private colunasDeVolta: string | null = null;

  /** `conflito` só no upsert: as colunas do `onConflict`. */
  constructor(
    private readonly pool: pg.Pool,
    private readonly tabela: string,
    private readonly linha: Record<string, unknown>,
    private readonly conflito: readonly string[] | null = null,
  ) {}

  select(colunas = "*"): this {
    this.colunasDeVolta = colunas;
    return this;
  }

  private async montar(): Promise<{ texto: string; valores: unknown[] }> {
    const chaves = Object.keys(this.linha);
    const valores = await valoresDeEscrita(this.pool, this.tabela, this.linha);
    const marcas = chaves.map((_, i) => `$${i + 1}`).join(", ");
    const texto =
      `insert into public."${this.tabela}" (${chaves.map((k) => `"${k}"`).join(", ")}) values (${marcas})` +
      (this.conflito ? noConflito(this.conflito, chaves) : "") +
      (this.colunasDeVolta ? ` returning ${colunasSql(this.colunasDeVolta)}` : "");
    return { texto, valores };
  }

  async single(): Promise<RespostaFalsa<T>> {
    try {
      const { texto, valores } = await this.montar();
      const r = await this.pool.query(texto, valores);
      return { data: (r.rows[0] ?? null) as T, error: null };
    } catch (e) {
      return { data: null, error: erroDe(e) };
    }
  }

  /**
   * Difere de `single` no que faz com o ERRO, não com o sucesso: quem usa
   * `maybeSingle` num insert está dizendo "se não deu, sigo sem" — é o caso do
   * item da Central, que não pode derrubar o vencimento das propostas.
   */
  async maybeSingle(): Promise<RespostaFalsa<T>> {
    return this.single();
  }

  then<R1 = RespostaFalsa<null>, R2 = never>(
    aoResolver?: ((v: RespostaFalsa<null>) => R1 | PromiseLike<R1>) | null,
    aoRejeitar?: ((r: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.montar()
      .then(({ texto, valores }) => this.pool.query(texto, valores))
      .then(() => ({ data: null, error: null }) as RespostaFalsa<null>)
      .catch((e: unknown) => ({ data: null, error: erroDe(e) }) as RespostaFalsa<null>)
      .then(aoResolver, aoRejeitar);
  }
}


/**
 * UPDATE com filtros — a forma `.update(obj).eq(a,b).select(cols).maybeSingle()`.
 *
 * Nasceu porque `patchContactHandler` a usa, e o adaptador ESTOUROU ao ser
 * chamado (em vez de devolver vazio, que teria deixado o teste verde medindo
 * nada). O `naoImplementado` fez o trabalho dele.
 */
class AtualizacaoPg<T> implements PromiseLike<RespostaFalsa<unknown>> {
  /** [operador, coluna, valor] — mesmo contrato do `ConsultaPg`. */
  private filtros: Array<[string, string, unknown]> = [];
  private colunasDeVolta: string | null = null;
  /** Uma cláusula por `.or()` — o PostgREST conjunta chamadas seguidas com AND. */
  private ous: Array<ReturnType<typeof ouTemporal>> = [];

  constructor(
    private readonly pool: pg.Pool,
    private readonly tabela: string,
    private readonly patch: Record<string, unknown>,
    /**
     * `update(patch, { count: "exact" })` — a reivindicação condicional
     * (compare-and-set) lê `count` para saber se venceu. Ignorar a opção
     * devolvia `count` ausente, e todo CAS sob o adaptador "perdia".
     */
    private readonly opcoes?: { count?: "exact" },
  ) {}

  eq(coluna: string, valor: unknown): this {
    this.filtros.push(["=", coluna, valor]);
    return this;
  }

  lte(coluna: string, valor: unknown): this { this.filtros.push(["<=", coluna, valor]); return this; }
  /** `.neq()` na ESCRITA — o claim do export worker (`status <> completed/refused`, #6680). */
  neq(coluna: string, valor: unknown): this { this.filtros.push(["<>", coluna, valor]); return this; }
  or(expressao: string): this { this.ous.push(ouTemporal(expressao)); return this; }
  /** `.in(coluna, lista)` na ESCRITA — a guarda de estado da rota do art. 12.º (só pedido aberto). */
  in(coluna: string, valores: unknown): this {
    this.filtros.push(["= any", coluna, listaDoPostgrest(valores)]);
    return this;
  }

  /**
   * `.is()` na ESCRITA — o caminho que motivou a peça.
   *
   * O ingest do Zernio grava o telefone do contato recém-criado com
   * `update(...).eq("id", id).is("phone_number", null)`: a condição é uma
   * TRAVA, o telefone só é escrito se ainda estiver vazio. Sem `is` no
   * builder de update, esse `update` estourava em vez de filtrar.
   */
  is(coluna: string, valor: unknown): this {
    this.filtros.push(["is", coluna, valor]);
    return this;
  }

  /** `.not(coluna, operador, valor)` — a negação textual do PostgREST. */
  not(coluna: string, operador: string, valor: unknown): this {
    if (operador === "in") {
      this.filtros.push(["not = any", coluna, listaDoPostgrest(valor)]);
      return this;
    }
    if (operador === "eq") {
      this.filtros.push(["<>", coluna, valor]);
      return this;
    }
    // `.not(col, "cs", {...})` — "não contém este par" em JSONB; ver a irmã na
    // leitura acima e a recusa de LGPD (#6741).
    if (operador === "cs") {
      this.filtros.push(["not @>", coluna, typeof valor === "string" ? valor : JSON.stringify(valor)]);
      return this;
    }
    // `.not(col, "is", null)` — nasceu pela cascata de LGPD (0497), que só
    // apaga a transcrição de mensagem que AINDA a tem. Um `is not` que não
    // filtrasse faria a varredura parecer idempotente sem ser.
    if (operador === "is") {
      this.filtros.push(["is not", coluna, valor]);
      return this;
    }
    return naoImplementado(`not(${operador})`);
  }

  select(colunas = "*"): this {
    this.colunasDeVolta = colunas;
    return this;
  }

  private async montar(): Promise<{ texto: string; valores: unknown[] }> {
    const valores = await valoresDeEscrita(this.pool, this.tabela, this.patch);
    const sets = Object.keys(this.patch).map((k, i) => `"${k}" = $${i + 1}`);
    const onde = this.filtros.map(([op, c, v]) => {
      // `is` não gasta placeholder: a palavra entra inline.
      if (op === "is") return `${colunaSql(c)} is ${literalDeIs(v)}`;
      if (op === "is not") return `${colunaSql(c)} is not ${literalDeIs(v)}`;
      valores.push(v);
      if (op === "not @>") return `not (${colunaSql(c)} @> $${valores.length}::jsonb)`;
      if (op === "not = any") return `not (${colunaSql(c)} = any($${valores.length}))`;
      if (op === "= any") return `${colunaSql(c)} = any($${valores.length})`;
      return `${colunaSql(c)} ${op} $${valores.length}`;
    });
    for (const ou of this.ous) {
      valores.push(ou.valor);
      onde.push(`("${ou.coluna}" is null or "${ou.coluna}" ${ou.operador} $${valores.length})`);
    }
    let texto = `update public."${this.tabela}" set ${sets.join(", ")}`;
    if (onde.length > 0) texto += ` where ${onde.join(" and ")}`;
    if (this.colunasDeVolta) texto += ` returning ${colunasSql(this.colunasDeVolta)}`;
    return { texto, valores };
  }

  async maybeSingle(): Promise<RespostaFalsa<T>> {
    try {
      const { texto, valores } = await this.montar();
      const r = await this.pool.query(texto, valores);
      if (r.rows.length > 1) {
        return { data: null, error: { message: "multiple rows returned", code: "PGRST116" } };
      }
      return { data: (r.rows[0] ?? null) as T, error: null };
    } catch (e) {
      return { data: null, error: erroDe(e) };
    }
  }

  async single(): Promise<RespostaFalsa<T>> {
    const r = await this.maybeSingle();
    if (r.error) return r;
    if (r.data === null) {
      return { data: null, error: { message: "no rows returned", code: "PGRST116" } };
    }
    return r;
  }

  /**
   * ⚠️ Com `.select()`, o `await` direto devolve AS LINHAS — não `null`.
   *
   * A primeira versão devolvia `{data: null}` sempre, e isso quebrava um padrão
   * que o repo usa como TRAVA: `update().eq(id).eq(stage_id).select("id")` e
   * depois `if (linhas.length === 0)` para detectar "um humano moveu o card no
   * meio da operação". Com `null`, toda escrita bem-sucedida virava
   * `conflito_humano` — o adaptador afirmava que a trava tinha disparado
   * quando o UPDATE tinha funcionado.
   *
   * Sem `.select()`, `data: null` continua certo: é o que o PostgREST devolve.
   */
  then<R1 = RespostaFalsa<unknown>, R2 = never>(
    aoResolver?: ((v: RespostaFalsa<unknown>) => R1 | PromiseLike<R1>) | null,
    aoRejeitar?: ((r: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    const pediuRetorno = this.colunasDeVolta !== null;
    const pediuContagem = this.opcoes?.count === "exact";
    return this.montar()
      .then(({ texto, valores }) => this.pool.query(texto, valores))
      .then(
        (r) =>
          ({
            data: pediuRetorno ? r.rows : null,
            error: null,
            ...(pediuContagem ? { count: r.rowCount ?? 0 } : {}),
          }) as RespostaFalsa<unknown>,
      )
      .catch((e: unknown) => ({ data: null, error: erroDe(e) }) as RespostaFalsa<unknown>)
      .then(aoResolver, aoRejeitar);
  }
}

/**
 * `rpc(nome, args)` — chamada de função por argumentos NOMEADOS, como o
 * PostgREST faz. Sem isto, todo caminho que emite evento (`emit_event`) morre no
 * meio do handler sob teste.
 */
async function chamarRpc(
  pool: pg.Pool,
  nome: string,
  args: Record<string, unknown>,
): Promise<RespostaFalsa<unknown>> {
  const chaves = Object.keys(args);
  // Lista vai como array do Postgres (`text[]`, `uuid[]`), MENOS onde a função
  // pede `jsonb`: lá o PostgREST manda JSON, e `[]` como array do Postgres vira
  // `'{}'::jsonb` — um objeto. `fn_conversation_patch` recusa isso (#6122).
  const jsonb = new Set<string>();
  if (chaves.some((k) => Array.isArray(args[k]))) {
    const { rows } = await pool.query<{ nome: string }>(
      `select a.nome
         from pg_catalog.pg_proc p,
              unnest(p.proargnames, coalesce(p.proallargtypes, p.proargtypes::oid[])) as a(nome, tipo)
        where p.pronamespace = 'public'::regnamespace and p.proname = $1
          and a.tipo in ('jsonb'::regtype, 'json'::regtype)`,
      [nome],
    );
    for (const r of rows) jsonb.add(r.nome);
  }
  const valores = chaves.map((k) => {
    const v = args[k];
    if (Array.isArray(v)) return jsonb.has(k) ? JSON.stringify(v) : v;
    return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
  });
  const nomeados = chaves.map((k, i) => `${k} => $${i + 1}`).join(", ");
  try {
    const r = await pool.query(`select public."${nome}"(${nomeados}) as valor`, valores);
    return { data: (r.rows[0] as { valor: unknown } | undefined)?.valor ?? null, error: null };
  } catch (e) {
    return { data: null, error: erroDe(e) };
  }
}

/**
 * O cast para `SupabaseClient` é deliberado e está confinado a esta linha: o
 * tipo real tem dezenas de membros que este objeto não tem, e listá-los como
 * `undefined` só esconderia a mesma verdade com mais texto.
 */
export function pgComoSupabase(pool: pg.Pool, limites: LimitesDoPostgrest = {}): SupabaseClient {
  return {
    from(tabela: string) {
      return {
        select: (colunas = "*", opcoes?: { count?: "exact"; head?: boolean }) =>
          new ConsultaPg(pool, tabela, colunas, opcoes, limites),
        insert: (linha: Record<string, unknown>) => new InsercaoPg(pool, tabela, linha),
        update: (patch: Record<string, unknown>, opcoes?: { count?: "exact" }) =>
          new AtualizacaoPg(pool, tabela, patch, opcoes),
        delete: () => naoImplementado("delete"),
        upsert: (linha: Record<string, unknown>, opcoes?: { onConflict?: string; ignoreDuplicates?: boolean }) =>
          !opcoes?.onConflict || opcoes.ignoreDuplicates
            ? naoImplementado(`upsert(${JSON.stringify(opcoes ?? {})})`)
            : new InsercaoPg(pool, tabela, linha, opcoes.onConflict.split(",").map((c) => c.trim())),
      };
    },
    rpc: (nome: string, args: Record<string, unknown> = {}) => chamarRpc(pool, nome, args),
  } as unknown as SupabaseClient;
}
