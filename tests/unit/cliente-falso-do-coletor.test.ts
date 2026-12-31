/**
 * O cliente falso do coletor é ESTRITO — e é este arquivo que o prova (#5962).
 *
 * Os testes do coletor passam com qualquer dublê que responda. O que faz o cliente
 * falso de `tests/helpers/` valer é recusar o que não está na superfície, em vez de
 * engolir: sem isto, um auxiliar que voltasse a aceitar um método desconhecido
 * deixaria todos eles verdes. Nada aqui chama o coletor.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";

import { clienteEmMemoria, type Linha } from "@/tests/helpers/coletor-em-memoria";
import { clienteSqlDoColetor } from "@/tests/helpers/coletor-em-sql";

const emMemoria = (linhas: Linha[] = [{ id: "a" }]) =>
  clienteEmMemoria({ linhas: () => ({ t: linhas }) });

/** `JSON.stringify` lança nele: a mensagem de recusa não pode depender disso. */
const circular: Record<string, unknown> = {};
circular.eu = circular;

/** `->>` devolve texto: um segundo passo depois dele não existe no Postgres. */
const NO_MEIO = "metadata->>group_sender->>phone";

/** Um `pg.Pool` só com `query`: guarda o que foi mandado e responde o mínimo, ou o erro pedido. */
function poolFalso(codigoDoErro?: string) {
  const enviados: Array<{ sql: string; valores: unknown[] }> = [];
  const pool = {
    query: async (sql: string, valores: unknown[]) => {
      enviados.push({ sql, valores });
      if (codigoDoErro) throw Object.assign(new Error("falha do banco"), { code: codigoDoErro });
      return { rows: sql.startsWith("select count") ? [{ n: 3 }] : [] };
    },
  } as unknown as pg.Pool;
  return { pool, enviados };
}

/** Chama pelo nome o que o TypeScript não deixaria chamar: é justamente a forma recusada. */
type Chamavel = Record<string, (...args: unknown[]) => unknown>;

const naConsulta =
  (metodo: string, ...args: unknown[]) =>
  () => {
    const consulta = emMemoria().from("t").select("id") as unknown as Chamavel;
    return consulta[metodo]!(...args);
  };

const noCliente =
  (metodo: string, ...args: unknown[]) =>
  () =>
    (emMemoria() as unknown as Chamavel)[metodo]!(...args);

describe("o que está fora da superfície lança, nomeando método e forma", () => {
  it.each([
    ["método que o coletor não usa", naConsulta("gte", "created_at", "x"), "gte(created_at)"],
    ["single", naConsulta("single"), "single()"],
    ["método do cliente", noCliente("rpc", "fn_qualquer"), "rpc(fn_qualquer)"],
    ["not com operador diferente de is", naConsulta("not", "x", "eq", "y"), "not(x, eq)"],
    ["or fora da gramática", naConsulta("or", "a.gt.1"), "or(a.gt.1)"],
    ["or que não é texto", naConsulta("or", 123), "or(123)"],
    [
      "order com ascending que não é boolean",
      naConsulta("order", "a", { ascending: "desc" }),
      'order(a, ascending="desc")',
    ],
    [
      "order com nullsFirst que não é boolean",
      naConsulta("order", "a", { nullsFirst: "false" }),
      'order(a, nullsFirst="false")',
    ],
    ["limit fora do inteiro seguro", naConsulta("limit", 1e21), "limit(1e+21)"],
    ["range fora do inteiro seguro", naConsulta("range", 1e21, 1e21), "range(1e+21, 1e+21)"],
    [
      "range cujo tamanho calculado não cabe",
      naConsulta("range", 0, Number.MAX_SAFE_INTEGER),
      "range(0, 9007199254740991)",
    ],
    ["order com bigint", naConsulta("order", "a", { ascending: 1n }), "order(a, ascending=1)"],
    [
      "order com objeto circular",
      naConsulta("order", "a", { nullsFirst: circular }),
      "order(a, nullsFirst=[object Object])",
    ],
    [
      "order com opção herdada",
      naConsulta("order", "a", Object.create({ nullsFirst: "false" })),
      'order(a, nullsFirst="false")',
    ],
    [
      "order com opção não enumerável",
      naConsulta("order", "a", Object.defineProperty({}, "ascending", { value: "desc" })),
      'order(a, ascending="desc")',
    ],
    [
      "order com opção herdada que não conhece",
      naConsulta("order", "a", Object.create({ referencedTable: "x" })),
      "order(a, referencedTable)",
    ],
    [
      "select com head herdado que não é boolean",
      () =>
        emMemoria()
          .from("t")
          .select("id", Object.create({ head: "true" })),
      'select(opção head="true")',
    ],
    ["->> no meio, na projeção", () => emMemoria().from("t").select(NO_MEIO), `select(${NO_MEIO})`],
    [
      "->> no meio, na projeção com apelido",
      () => emMemoria().from("t").select(`tel:${NO_MEIO}`),
      `select(tel:${NO_MEIO})`,
    ],
    [
      "->> no meio, na projeção em SQL",
      () => clienteSqlDoColetor(poolFalso().pool).from("t").select(NO_MEIO),
      `select(${NO_MEIO})`,
    ],
    ["->> no meio, no eq", naConsulta("eq", NO_MEIO, "x"), `eq(${NO_MEIO})`],
    ["->> no meio, no in", naConsulta("in", NO_MEIO, ["x"]), `in(${NO_MEIO})`],
    ["->> no meio, no not", naConsulta("not", NO_MEIO, "is", null), `not(${NO_MEIO})`],
    ["->> no meio, no or", naConsulta("or", `${NO_MEIO}.eq.x`), `or(${NO_MEIO}.eq.x)`],
    ["->> no meio, no order", naConsulta("order", NO_MEIO), `order(${NO_MEIO})`],
  ])("%s", (_caso, chamar, forma) => {
    expect(chamar).toThrow(`filtro não suportado: ${forma}`);
  });

  it.each([
    ["memória", () => emMemoria()],
    ["SQL", () => clienteSqlDoColetor(poolFalso().pool)],
  ])("from malformado é recusado no construtor, em %s", (_familia, cliente) => {
    expect(() => cliente().from("nome de tabela")).toThrow(
      "filtro não suportado: from(nome de tabela)",
    );
    // Um objeto com `toString` passaria pela regex e seria interpolado no SQL.
    expect(() => cliente().from({ toString: () => "t" } as unknown as string)).toThrow(
      "filtro não suportado: from(",
    );
  });
});

describe("em memória, responde como o banco", () => {
  it("head sem count passa pela injeção de erro da tabela: o 42P01 volta", async () => {
    const erro = { code: "42P01", message: 'relation "ausente" does not exist' };
    const cliente = clienteEmMemoria({ linhas: () => ({}), erro: () => erro });
    const resposta = await cliente.from("ausente").select("id", { head: true });
    expect(resposta).toEqual({ data: null, error: erro, count: null });
  });

  it("caminho JSON sem apelido volta com o nome da última chave", async () => {
    const cliente = emMemoria([{ metadata: { group_sender: { phone: "+5511" } } }]);
    const resposta = await cliente.from("t").select("metadata->group_sender->>phone");
    expect(resposta.data).toEqual([{ phone: "+5511" }]);
  });

  it("-> antes do ->> segue aceito na projeção e no filtro", async () => {
    const cliente = emMemoria([{ metadata: { group_sender: { phone: "+5511" } } }]);
    const resposta = await cliente
      .from("t")
      .select("metadata->group_sender->>phone")
      .eq("metadata->group_sender->>phone", "+5511");
    expect(resposta.data).toEqual([{ phone: "+5511" }]);
  });

  it("o or filtra: passa só a linha que casa um dos termos", async () => {
    const cliente = emMemoria([
      { id: "a", contact_id: "c1" },
      { id: "b", person_id: "p1" },
      { id: "c", contact_id: "outro" },
    ]);
    const resposta = await cliente.from("t").select("id").or("contact_id.eq.c1,person_id.eq.p1");
    expect(resposta.data).toEqual([{ id: "a" }, { id: "b" }]);
  });

  it("maybeSingle com duas linhas é erro, e não a primeira", async () => {
    const cliente = emMemoria([{ id: "a" }, { id: "b" }]);
    const resposta = await cliente.from("t").select("id").maybeSingle();
    expect(resposta).toMatchObject({ data: null, error: { code: "PGRST116" } });
  });
});

describe("na família SQL, o comando montado (sem banco)", () => {
  it("projeção, filtros, ordem com a posição dos nulos e paginação", async () => {
    const { pool, enviados } = poolFalso();
    await clienteSqlDoColetor(pool)
      .from("t")
      .select("id, tel:metadata->>phone, metadata->group_sender->>lid")
      .eq("organization_id", "o1")
      .in("kind", ["a", "b"])
      .not("matched_at", "is", null)
      .or("contact_id.eq.c1,metadata->>contact_id.eq.c1")
      .order("created_at", { ascending: false, nullsFirst: false })
      .range(500, 999);

    expect(enviados).toEqual([
      {
        sql:
          `with linha_do_coletor as (select "id","metadata"->>'phone' as "tel",` +
          `"metadata"->'group_sender'->>'lid' as "lid" from "t"` +
          ` where "organization_id"=$1 and "kind"=any($2) and "matched_at" is not null` +
          ` and ("contact_id"=$3 or "metadata"->>'contact_id'=$4)` +
          ` order by "created_at" desc nulls last limit 500 offset 500)` +
          ` select to_jsonb(linha_do_coletor) j from linha_do_coletor`,
        valores: ["o1", ["a", "b"], "c1", "c1"],
      },
    ]);
  });

  it("order lê cada opção uma vez: vai para o comando o valor que foi validado", async () => {
    let leituras = 0;
    const opcoes = {
      ascending: false,
      get nullsFirst(): boolean {
        leituras += 1;
        // Uma segunda leitura traria o texto "false", que é verdadeiro em JavaScript.
        return (leituras === 1 ? false : "false") as unknown as boolean;
      },
    };
    const { pool, enviados } = poolFalso();
    await clienteSqlDoColetor(pool).from("t").select("id").order("a", opcoes);
    expect(leituras).toBe(1);
    expect(enviados[0]?.sql).toContain(`order by "a" desc nulls last`);
  });

  it("head com count conta sobre a consulta, com a projeção dentro", async () => {
    const { pool, enviados } = poolFalso();
    const resposta = await clienteSqlDoColetor(pool)
      .from("t")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", "o1");
    expect(enviados.map((e) => e.sql)).toEqual([
      `select count(*)::int n from (select "id" from "t" where "organization_id"=$1) s`,
    ]);
    expect(resposta).toEqual({ data: null, error: null, count: 3 });
  });

  it("head sem count também vai ao banco, com limit 0", async () => {
    const { pool, enviados } = poolFalso();
    const resposta = await clienteSqlDoColetor(pool).from("t").select("id", { head: true });
    expect(enviados.map((e) => e.sql)).toEqual([`select "id" from "t" limit 0`]);
    expect(resposta).toEqual({ data: null, error: null, count: null });
  });

  it("do banco, só o 42P01 volta como error; qualquer outra falha lança", async () => {
    const ausente = await clienteSqlDoColetor(poolFalso("42P01").pool).from("t").select("id");
    expect(ausente.error).toEqual({ code: "42P01", message: "falha do banco" });
    await expect(
      clienteSqlDoColetor(poolFalso("42703").pool).from("t").select("id"),
    ).rejects.toThrow("falha do banco");
  });
});
