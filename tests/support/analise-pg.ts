import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

/**
 * O pedaço do cliente do Supabase que a análise usa, sobre Postgres puro (`pnpm test:db` não tem
 * PostgREST). Imita o que muda resultado: corte em 1000 linhas sem aviso, carimbo em texto com
 * microssegundos, coluna calculada, erro devolvido e não lançado. Método que falta estoura.
 */
const TETO = 1000;
const nome = (c: string) => `"${c.replaceAll('"', "")}"`;

/** O único recurso embutido coberto: a situação da empresa, que toda tabela do módulo tem. */
const EMPRESA = "organizations:organization_id!inner(status)";
const daEmpresa = (o: string) => `(select ${o} from public.organizations o where o.id = t.organization_id)`;

/** `metadata->>x`, `a->b->>c`, a situação da empresa ou coluna simples. */
function coluna(texto: string): string {
  if (texto === "organizations.status") return daEmpresa("o.status");
  const partes = texto.split(/(->>|->)/);
  return partes.reduce((sql, p, i) => (i === 0 ? `t.${nome(p)}` : i % 2 === 1 ? sql + p : `${sql}'${p}'`), "");
}
function selecao(colunas: string): string {
  if (colunas.trim() === "*") return "t.*";
  if (colunas.replace(EMPRESA, "").includes("(")) throw new Error(`recurso embutido não coberto: ${colunas}`);
  return colunas.split(",").map((bruta) => {
    if (bruta.trim() === EMPRESA) return `${daEmpresa("json_build_object('status', o.status)")} as organizations`;
    const [, apelido, origem] = /^\s*(?:([a-z_]+):)?(.+?)\s*$/.exec(bruta)!;
    return `${coluna(origem!)} as ${nome(apelido ?? origem!)}`;
  }).join(", ");
}
function separar(texto: string): string[] {
  const partes: string[] = [];
  let nivel = 0;
  let atual = "";
  for (const c of texto) {
    if (c === "(") nivel += 1;
    if (c === ")") nivel -= 1;
    if (c === "," && nivel === 0) {
      partes.push(atual);
      atual = "";
    } else atual += c;
  }
  return [...partes, atual];
}

const SIMPLES: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like" };

class Consulta implements PromiseLike<unknown> {
  private acao: "ler" | "inserir" | "mudar" | "apagar" = "ler";
  private colunas: string | null = null;
  private onde: string[] = [];
  private valores: unknown[] = [];
  private ordem: string[] = [];
  private faixa: [number, number] | null = null;
  private conta = false;
  private soConta = false;
  private forma: "lista" | "uma" | "talvez" = "lista";
  private linhas: Record<string, unknown>[] = [];
  private conflito = "";

  constructor(private readonly pool: pg.Pool, private readonly fonte: string, valores: unknown[] = []) {
    this.valores = valores;
  }
  private v(valor: unknown): string {
    this.valores.push(valor);
    return `$${this.valores.length}`;
  }
  private condicao(c: string, op: string, valor: unknown): string {
    const col = coluna(c);
    if (op === "is") return `${col} is ${valor === null || valor === "null" ? "null" : String(valor)}`;
    if (op === "in") {
      const lista = Array.isArray(valor) ? valor : String(valor).replace(/^\(|\)$/g, "").split(",");
      return lista.length === 0 ? "false" : `${col} in (${lista.map((x) => this.v(x)).join(", ")})`;
    }
    const sql = SIMPLES[op];
    if (!sql) throw new Error(`operador não coberto: ${op}`);
    return `${col} ${sql} ${this.v(valor)}`;
  }
  private frase(texto: string): string {
    const grupo = /^(and|or)\((.*)\)$/s.exec(texto);
    if (grupo) return `(${separar(grupo[2]!).map((p) => this.frase(p)).join(` ${grupo[1]} `)})`;
    const [, c, op, valor] = /^([^.]+)\.([a-z]+)\.(.*)$/s.exec(texto)!;
    return this.condicao(c!, op!, valor);
  }

  select(colunas = "*", opcoes?: { count?: string; head?: boolean }) {
    this.colunas = colunas;
    this.conta = opcoes?.count === "exact";
    this.soConta = opcoes?.head === true;
    return this;
  }
  insert(linhas: Record<string, unknown> | Record<string, unknown>[]) {
    this.acao = "inserir";
    this.linhas = Array.isArray(linhas) ? linhas : [linhas];
    return this;
  }
  upsert(linhas: Record<string, unknown> | Record<string, unknown>[], o: { onConflict: string; ignoreDuplicates?: boolean }) {
    this.insert(linhas);
    const alvo = o.onConflict.split(",");
    const mudam = Object.keys(this.linhas[0] ?? {}).filter((c) => !alvo.includes(c));
    this.conflito = ` on conflict (${alvo.map(nome).join(", ")}) do ${
      o.ignoreDuplicates ? "nothing" : `update set ${mudam.map((c) => `${nome(c)} = excluded.${nome(c)}`).join(", ")}`
    }`;
    return this;
  }
  update(campos: Record<string, unknown>) {
    this.acao = "mudar";
    this.linhas = [campos];
    return this;
  }
  delete() {
    this.acao = "apagar";
    return this;
  }
  eq = (c: string, valor: unknown) => this.filtrar(c, "eq", valor);
  neq = (c: string, valor: unknown) => this.filtrar(c, "neq", valor);
  gt = (c: string, valor: unknown) => this.filtrar(c, "gt", valor);
  gte = (c: string, valor: unknown) => this.filtrar(c, "gte", valor);
  lt = (c: string, valor: unknown) => this.filtrar(c, "lt", valor);
  lte = (c: string, valor: unknown) => this.filtrar(c, "lte", valor);
  is = (c: string, valor: unknown) => this.filtrar(c, "is", valor);
  in = (c: string, valor: unknown) => this.filtrar(c, "in", valor);
  private filtrar(c: string, op: string, valor: unknown) {
    this.onde.push(this.condicao(c, op, valor));
    return this;
  }
  not(c: string, op: string, valor: unknown) {
    this.onde.push(`not (${this.condicao(c, op, valor)})`);
    return this;
  }
  or(texto: string) {
    this.onde.push(this.frase(`or(${texto})`));
    return this;
  }
  overlaps(c: string, literal: string) {
    this.onde.push(`${coluna(c)} && ${this.v(literal)}`);
    return this;
  }
  contains(c: string, json: string) {
    this.onde.push(`${coluna(c)} @> ${this.v(json)}`);
    return this;
  }
  order(c: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) {
    this.ordem.push(`${coluna(c)} ${o.ascending === false ? "desc" : "asc"}${o.nullsFirst === undefined ? "" : ` nulls ${o.nullsFirst ? "first" : "last"}`}`);
    return this;
  }
  range(de: number, ate: number) {
    this.faixa = [de, ate - de + 1];
    return this;
  }
  limit(n: number) {
    this.faixa = [0, n];
    return this;
  }
  returns() {
    return this;
  }
  single() {
    this.forma = "uma";
    return this;
  }
  maybeSingle() {
    this.forma = "talvez";
    return this;
  }

  private sql(): string {
    const filtro = this.onde.length > 0 ? ` where ${this.onde.join(" and ")}` : "";
    const volta = this.colunas ? ` returning ${selecao(this.colunas)}` : "";
    if (this.acao === "ler") {
      const [pular, quantas] = this.faixa ?? [0, TETO];
      return `select ${selecao(this.colunas ?? "*")} from ${this.fonte} t${filtro}${
        this.ordem.length > 0 ? ` order by ${this.ordem.join(", ")}` : ""
      } limit ${Math.min(quantas, TETO)} offset ${pular}`;
    }
    if (this.acao === "apagar") return `delete from ${this.fonte} t${filtro}${volta}`;
    if (this.acao === "mudar") {
      const campos = Object.keys(this.linhas[0]!);
      const novo = this.v(JSON.stringify(this.linhas[0]));
      return `update ${this.fonte} t set ${campos.map((c) => `${nome(c)} = n.${nome(c)}`).join(", ")}
        from json_populate_record(null::${this.fonte}, ${novo}) n${filtro}${volta}`;
    }
    const campos = [...new Set(this.linhas.flatMap((l) => Object.keys(l)))].map(nome).join(", ");
    return `insert into ${this.fonte} as t (${campos}) select ${campos} from json_populate_recordset(null::${this.fonte}, ${this.v(
      JSON.stringify(this.linhas),
    )})${this.conflito}${volta}`;
  }

  espera: void | Promise<void> = undefined;

  private async rodar(): Promise<{ data: unknown; error: { message: string; code?: string } | null; count: number | null }> {
    try {
      let count: number | null = null;
      if (this.conta) {
        const filtro = this.onde.length > 0 ? ` where ${this.onde.join(" and ")}` : "";
        count = Number((await this.pool.query(`select count(*) as n from ${this.fonte} t${filtro}`, [...this.valores])).rows[0].n);
      }
      if (this.soConta) return { data: null, error: null, count };
      const sql = this.sql();
      if (this.acao !== "ler" && !this.colunas) {
        await this.pool.query(sql, this.valores);
        return { data: null, error: null, count };
      }
      const texto = this.acao === "ler" ? `select row_to_json(x)::text as l from (${sql}) x` : `with x as (${sql}) select row_to_json(x)::text as l from x`;
      const linhas = (await this.pool.query<{ l: string }>(texto, this.valores)).rows.map((r) => JSON.parse(r.l) as unknown);
      if (this.forma === "lista") return { data: linhas, error: null, count };
      if (linhas.length > 1 || (this.forma === "uma" && linhas.length === 0)) {
        return { data: null, error: { message: `esperava uma linha, vieram ${linhas.length}`, code: "PGRST116" }, count };
      }
      return { data: linhas[0] ?? null, error: null, count };
    } catch (erro) {
      const e = erro as Error & { code?: string };
      return { data: null, error: { message: e.message, code: e.code }, count: null };
    }
  }
  then<A, B>(certo?: ((v: Awaited<ReturnType<Consulta["rodar"]>>) => A | PromiseLike<A>) | null, errado?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve(this.espera).then(() => this.rodar()).then(certo, errado);
  }
}

class Funcao implements PromiseLike<unknown> {
  constructor(private readonly pool: pg.Pool, private readonly funcao: string, private readonly args: Record<string, unknown>) {}
  async rodar() {
    try {
      const { sql, valores } = chamada(this.funcao, this.args);
      const { rows } = await this.pool.query<{ v: string | null }>(`select to_json(${sql})::text as v`, valores);
      return { data: rows[0]!.v === null ? null : (JSON.parse(rows[0]!.v) as unknown), error: null };
    } catch (erro) {
      const e = erro as Error & { code?: string };
      return { data: null, error: { message: e.message, code: e.code } };
    }
  }
  then<A, B>(certo?: ((v: Awaited<ReturnType<Funcao["rodar"]>>) => A | PromiseLike<A>) | null, errado?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return this.rodar().then(certo, errado);
  }
}
function chamada(funcao: string, args: Record<string, unknown>) {
  const nomes = Object.keys(args);
  const valores = nomes.map((n) => (args[n] !== null && typeof args[n] === "object" ? JSON.stringify(args[n]) : args[n]));
  return { sql: `public.${nome(funcao)}(${nomes.map((n, i) => `${nome(n)} => $${i + 1}`).join(", ")})`, valores };
}

/** `antes` roda antes de cada consulta à tabela: serve para derrubar ou segurar a execução num ponto escolhido. */
export function supabaseSobrePg(pool: pg.Pool, conjuntos: readonly string[] = [], antes: (tabela: string) => void | Promise<void> = () => {}): SupabaseClient {
  return {
    from(tabela: string) {
      const espera = antes(tabela);
      return Object.assign(new Consulta(pool, `public.${nome(tabela)}`), { espera });
    },
    rpc(funcao: string, args: Record<string, unknown> = {}, opcoes?: { count?: string }) {
      if (!conjuntos.includes(funcao)) return new Funcao(pool, funcao, args);
      const { sql, valores } = chamada(funcao, args);
      return new Consulta(pool, sql, valores).select("*", opcoes);
    },
  } as unknown as SupabaseClient;
}
