/**
 * O cliente falso do coletor que responde com SQL num Postgres real (`test:db`).
 *
 * A consulta é montada em `consulta-do-coletor.ts` (a superfície e a recusa do
 * que ela não tem). Aqui projeção, filtros, ordem, paginação e contagem viram
 * SQL: devolver `select *` esconderia vazamento de coluna no payload.
 *
 * Não é o PostgREST: não há RLS de sessão nem HTTP. É o suficiente para provar o
 * que o coletor PEDE ao banco e o que o banco responde. Do banco, só o `42P01`
 * (módulo não instalado) volta como `error`; qualquer outra falha lança, para não
 * virar seção vazia. Não estende `tests/support/meet-pg-supabase.ts`, que faz
 * `select *` e ignora `order` para outros invariantes.
 */
import type pg from "pg";

import {
  clienteDoColetor,
  type Filtro,
  type PlanoDaConsulta,
  type Valor,
} from "./consulta-do-coletor";

export interface OpcoesDoColetorEmSql {
  /** Recebe cada consulta executada: a tabela e o texto passado a `select()`. */
  aoLer?: (consulta: { tabela: string; colunas: string }) => void;
}

function identificador(nome: string): string {
  // O núcleo já recusa nome fora do formato; aqui é a última barreira antes do SQL.
  // `typeof` antes da regex: um objeto com `toString` passaria por ela e seria interpolado.
  if (typeof nome !== "string" || !/^[a-z_][a-z0-9_]*$/.test(nome)) {
    throw new Error(`identificador inválido: ${String(nome)}`);
  }
  return `"${nome}"`;
}

/** `metadata->group_sender->>phone` → `"metadata"->'group_sender'->>'phone'`. */
function campo(caminho: string): string {
  const [coluna, ...passos] = caminho.split(/(->>?)/);
  let sql = identificador(coluna!);
  for (let i = 0; i < passos.length; i += 2) sql += `${passos[i]}'${passos[i + 1]}'`;
  return sql;
}

function montarOnde(filtros: Filtro[], valores: unknown[]): string {
  const parametro = (valor: Valor | Valor[]) => {
    valores.push(valor);
    return `$${valores.length}`;
  };
  // O tipo de retorno declarado faz o compilador cobrar um `case` para cada filtro novo.
  const condicoes = filtros.map((filtro): string => {
    switch (filtro.tipo) {
      case "eq":
        return `${campo(filtro.coluna)}=${parametro(filtro.valor)}`;
      case "in":
        return `${campo(filtro.coluna)}=any(${parametro(filtro.valores)})`;
      case "nao_nulo":
        return `${campo(filtro.coluna)} is not null`;
      case "ou":
        return `(${filtro.termos
          .map(({ coluna, valor }) => `${campo(coluna)}=${parametro(valor)}`)
          .join(" or ")})`;
    }
  });
  return condicoes.length ? ` where ${condicoes.join(" and ")}` : "";
}

async function responder(pool: pg.Pool, plano: PlanoDaConsulta) {
  const valores: unknown[] = [];
  const onde = montarOnde(plano.filtros, valores);
  const projecao = plano.colunas
    .map(({ nome, fonte }) =>
      nome === fonte ? campo(fonte) : `${campo(fonte)} as ${identificador(nome)}`,
    )
    .join(",");
  const ordem = plano.ordens
    .map(
      (o) =>
        `${campo(o.coluna)} ${o.crescente ? "asc" : "desc"} nulls ${o.nulosPrimeiro ? "first" : "last"}`,
    )
    .join(",");
  // A consulta sem paginação, com a projeção e a ordem: `count` e `head` também a executam,
  // para tabela ou coluna que não existe errar mesmo quando nenhuma linha é pedida.
  const consulta =
    `select ${projecao} from ${identificador(plano.tabela)}${onde}` +
    (ordem ? ` order by ${ordem}` : "");

  // `count` é o total antes da paginação; `head` dispensa as linhas, não a consulta.
  const total = plano.contar
    ? ((await pool.query(`select count(*)::int n from (${consulta}) s`, valores)).rows[0]
        .n as number)
    : undefined;
  if (plano.cabeca) {
    if (!plano.contar) await pool.query(`${consulta} limit 0`, valores);
    return { total, linhas: [] };
  }

  const pagina =
    (plano.tamanho === undefined ? "" : ` limit ${plano.tamanho}`) +
    (plano.deslocamento === 0 ? "" : ` offset ${plano.deslocamento}`);
  const resultado = await pool.query(
    `with linha_do_coletor as (${consulta}${pagina}) select to_jsonb(linha_do_coletor) j from linha_do_coletor`,
    valores,
  );
  return { total, linhas: resultado.rows.map((r) => r.j as Record<string, unknown>) };
}

/** O `createAdminClient()` falso sobre o `pool` do teste. */
export function clienteSqlDoColetor(pool: pg.Pool, opcoes: OpcoesDoColetorEmSql = {}) {
  return clienteDoColetor(async (plano) => {
    opcoes.aoLer?.({ tabela: plano.tabela, colunas: plano.selecao });
    try {
      return await responder(pool, plano);
    } catch (erro) {
      // Tabela de módulo não instalado: o PostgREST devolve o erro, não lança.
      const { code, message } = erro as { code?: string; message: string };
      if (code !== "42P01") throw erro;
      return { erro: { code, message } };
    }
  }, async (nome, argumentos) => {
    const nomes = Object.keys(argumentos);
    const lista = nomes.map((n, i) => `${identificador(n)} => $${i + 1}`).join(", ");
    const { rows } = await pool.query(`select public.${identificador(nome)}(${lista}) as r`, Object.values(argumentos));
    return { data: rows[0].r as unknown, error: null };
  });
}
