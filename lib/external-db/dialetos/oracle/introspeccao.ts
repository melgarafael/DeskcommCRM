/**
 * Introspecção AO VIVO do Oracle. Mesmo contrato `TabelaExterna` do PostgreSQL e
 * do MySQL.
 *
 * O catálogo visível é o do usuário conectado: `owner = usuário em MAIÚSCULAS`
 * (o Oracle guarda identificadores não-quotados em maiúsculas). Lemos
 * `ALL_TABLES`, `ALL_VIEWS` e `ALL_TAB_COLUMNS`, sempre com bind (`:1`, `:2`...),
 * nunca concatenação. As chaves primárias vêm de `ALL_CONSTRAINTS`/
 * `ALL_CONS_COLUMNS` (`constraint_type = 'P'`), na ordem de `POSITION`.
 *
 * `schema` da API é o OWNER do Oracle; pedido com outro schema não existe.
 */
import { consultarOracle, type PoolOracle } from "./conexao";
import type { TabelaExterna } from "../../types";

interface LinhaCatalogo {
  schema: string;
  nome: string;
  tipo: string;
  coluna: string;
  tipo_dado: string;
  nulavel: string;
  posicao: number;
  estimativa: string | number | null;
}

interface LinhaChavePrimaria {
  schema: string;
  nome: string;
  coluna: string;
  posicao: number;
}

const SQL_CATALOGO = `
  select
    o.owner          as "schema",
    o.nome           as "nome",
    o.tipo           as "tipo",
    c.column_name    as "coluna",
    c.data_type      as "tipo_dado",
    c.nullable       as "nulavel",
    c.column_id      as "posicao",
    o.estimativa     as "estimativa"
  from (
    select owner, table_name as nome, 'TABLE' as tipo, num_rows as estimativa
      from all_tables
      where owner = :1
    union all
    select owner, view_name as nome, 'VIEW' as tipo, cast(null as number) as estimativa
      from all_views
      where owner = :2
  ) o
  join all_tab_columns c
    on c.owner = o.owner
   and c.table_name = o.nome
  where c.owner = :3
`;

const SQL_CHAVES_PRIMARIAS = `
  select
    cc.owner       as "schema",
    cc.table_name  as "nome",
    cc.column_name as "coluna",
    cc.position    as "posicao"
  from all_constraints c
  join all_cons_columns cc
    on cc.owner = c.owner
   and cc.constraint_name = c.constraint_name
   and cc.table_name = c.table_name
  where c.constraint_type = 'P'
    and c.owner = :1
`;

function ownerDe(usuario: string): string {
  return usuario.toUpperCase();
}

function tipoDe(t: string): TabelaExterna["tipo"] {
  if (t === "TABLE") return "tabela";
  if (t === "VIEW") return "view";
  return "outro";
}

function chave(schema: string, nome: string): string {
  return `${schema}\u0000${nome}`;
}

function chavesPrimariasDe(linhas: LinhaChavePrimaria[]): Map<string, string[]> {
  const mapa = new Map<string, string[]>();
  const ordenadas = [...linhas].sort((a, b) => Number(a.posicao) - Number(b.posicao));
  for (const linha of ordenadas) {
    const k = chave(linha.schema, linha.nome);
    const lista = mapa.get(k) ?? [];
    lista.push(linha.coluna);
    mapa.set(k, lista);
  }
  return mapa;
}

function agrupar(linhas: LinhaCatalogo[], chaves: Map<string, string[]>): TabelaExterna[] {
  const mapa = new Map<string, TabelaExterna>();
  for (const r of linhas) {
    const k = chave(r.schema, r.nome);
    let tabela = mapa.get(k);
    if (!tabela) {
      tabela = {
        schema: r.schema,
        nome: r.nome,
        tipo: tipoDe(r.tipo),
        colunas: [],
        chavePrimaria: chaves.get(k) ?? [],
        estimativaLinhas: Math.max(0, Math.round(Number(r.estimativa) || 0)),
      };
      mapa.set(k, tabela);
    }
    tabela.colunas.push({
      nome: r.coluna,
      tipo: r.tipo_dado,
      nulavel: r.nulavel === "Y",
      posicao: Number(r.posicao),
    });
  }
  return [...mapa.values()];
}

/** Todas as tabelas e views do owner do usuário conectado, com as colunas. */
export async function listarTabelasOracle(pool: PoolOracle, usuario: string): Promise<TabelaExterna[]> {
  const owner = ownerDe(usuario);
  const [{ rows }, { rows: chaves }] = await Promise.all([
    consultarOracle<LinhaCatalogo>(pool, `${SQL_CATALOGO} order by o.nome, c.column_id`, [owner, owner, owner]),
    consultarOracle<LinhaChavePrimaria>(pool, `${SQL_CHAVES_PRIMARIAS} order by cc.table_name, cc.position`, [owner]),
  ]);
  return agrupar(rows, chavesPrimariasDe(chaves));
}

/** Retrato de uma tabela/view. `null` quando não existe — inclusive para outro schema. */
export async function descreverTabelaOracle(
  pool: PoolOracle,
  usuario: string,
  schema: string,
  tabela: string,
): Promise<TabelaExterna | null> {
  const owner = ownerDe(usuario);
  if (schema !== owner) return null;
  const [{ rows }, { rows: chaves }] = await Promise.all([
    consultarOracle<LinhaCatalogo>(
      pool,
      `${SQL_CATALOGO} and o.nome = :4 order by c.column_id`,
      [owner, owner, owner, tabela],
    ),
    consultarOracle<LinhaChavePrimaria>(
      pool,
      `${SQL_CHAVES_PRIMARIAS} and cc.table_name = :2 order by cc.position`,
      [owner, tabela],
    ),
  ]);
  const [primeira] = agrupar(rows, chavesPrimariasDe(chaves));
  return primeira ?? null;
}

export async function colunasDaTabelaOracle(
  pool: PoolOracle,
  usuario: string,
  schema: string,
  tabela: string,
): Promise<Set<string> | null> {
  const descricao = await descreverTabelaOracle(pool, usuario, schema, tabela);
  if (!descricao) return null;
  return new Set(descricao.colunas.map((c) => c.nome));
}
