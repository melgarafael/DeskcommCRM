import { beforeEach, describe, expect, it, vi } from "vitest";

const { consultarMock } = vi.hoisted(() => ({ consultarMock: vi.fn() }));
vi.mock("./conexao", () => ({ consultarOracle: consultarMock }));

import { colunasDaTabelaOracle, descreverTabelaOracle, listarTabelasOracle } from "./introspeccao";
import type { PoolOracle } from "./conexao";

const POOL = {} as PoolOracle;

function linha(extra: Record<string, unknown> = {}) {
  return {
    schema: "SCOTT",
    nome: "PEDIDOS",
    tipo: "TABLE",
    coluna: "ID",
    tipo_dado: "NUMBER",
    nulavel: "N",
    posicao: 1,
    estimativa: 120,
    ...extra,
  };
}

function chave(extra: Record<string, unknown> = {}) {
  return { schema: "SCOTT", nome: "PEDIDOS", coluna: "ID", posicao: 1, ...extra };
}

function responder(tabelas: unknown[], chaves: unknown[]) {
  // Promise.all chama primeiro o catálogo e depois as chaves primárias.
  consultarMock.mockResolvedValueOnce({ rows: tabelas, fields: [] });
  consultarMock.mockResolvedValueOnce({ rows: chaves, fields: [] });
}

beforeEach(() => consultarMock.mockReset());

describe("listarTabelasOracle", () => {
  it("filtra por owner em MAIÚSCULAS via bind e lê ALL_TABLES, ALL_VIEWS, ALL_TAB_COLUMNS", async () => {
    responder([], []);
    await listarTabelasOracle(POOL, "scott");
    const chamadaCatalogo = consultarMock.mock.calls.find(([, sql]) => String(sql).includes("all_tab_columns"))!;
    const sql = String(chamadaCatalogo[1]);
    expect(chamadaCatalogo[2]).toEqual(["SCOTT", "SCOTT", "SCOTT"]);
    expect(sql).toContain("all_tables");
    expect(sql).toContain("all_views");
    expect(sql).toContain("all_tab_columns");
    expect(sql).toContain("owner = :1");
    expect(sql).toContain("owner = :2");
    expect(sql).toContain("c.owner = :3");
    expect(sql).not.toContain("SCOTT"); // o owner vai só por bind

    const chamadaChaves = consultarMock.mock.calls.find(([, sql]) => String(sql).includes("all_constraints"))!;
    expect(chamadaChaves[2]).toEqual(["SCOTT"]);
    expect(String(chamadaChaves[1])).toContain("all_cons_columns");
    expect(String(chamadaChaves[1])).toContain("constraint_type = 'P'");
  });

  it("agrupa colunas por tabela, converte tipo/NULL, PK composta e estimativa", async () => {
    responder(
      [
        linha(),
        linha({ coluna: "TOTAL", tipo_dado: "NUMBER", nulavel: "Y", posicao: 2 }),
        linha({ nome: "V_PEDIDOS", tipo: "VIEW", estimativa: null, coluna: "ID" }),
      ],
      [chave({ coluna: "ORG_ID", posicao: 1 }), chave({ coluna: "ID", posicao: 2 })],
    );
    const tabelas = await listarTabelasOracle(POOL, "scott");
    expect(tabelas).toHaveLength(2);
    expect(tabelas[0]).toEqual({
      schema: "SCOTT",
      nome: "PEDIDOS",
      tipo: "tabela",
      colunas: [
        { nome: "ID", tipo: "NUMBER", nulavel: false, posicao: 1 },
        { nome: "TOTAL", tipo: "NUMBER", nulavel: true, posicao: 2 },
      ],
      chavePrimaria: ["ORG_ID", "ID"],
      estimativaLinhas: 120,
    });
    expect(tabelas[1]).toMatchObject({
      nome: "V_PEDIDOS",
      tipo: "view",
      chavePrimaria: [],
      estimativaLinhas: 0,
    });
  });
});

describe("descreverTabelaOracle / colunasDaTabelaOracle", () => {
  it("schema diferente do owner: não existe e nem consulta", async () => {
    await expect(descreverTabelaOracle(POOL, "scott", "APP", "PEDIDOS")).resolves.toBeNull();
    expect(consultarMock).not.toHaveBeenCalled();
  });

  it("descreve tabela do owner com binds e devolve colunas como Set", async () => {
    responder([linha(), linha({ coluna: "TOTAL", posicao: 2 })], [chave()]);
    const d = await descreverTabelaOracle(POOL, "scott", "SCOTT", "PEDIDOS");
    expect(d?.nome).toBe("PEDIDOS");
    const catalogo = consultarMock.mock.calls.find(([, sql]) => String(sql).includes("all_tab_columns"))!;
    expect(catalogo[2]).toEqual(["SCOTT", "SCOTT", "SCOTT", "PEDIDOS"]);
    const pk = consultarMock.mock.calls.find(([, sql]) => String(sql).includes("all_constraints"))!;
    expect(pk[2]).toEqual(["SCOTT", "PEDIDOS"]);

    consultarMock.mockClear();
    responder([linha(), linha({ coluna: "TOTAL", posicao: 2 })], [chave()]);
    await expect(colunasDaTabelaOracle(POOL, "scott", "SCOTT", "PEDIDOS")).resolves.toEqual(new Set(["ID", "TOTAL"]));
  });

  it("tabela inexistente: null", async () => {
    responder([], []);
    await expect(descreverTabelaOracle(POOL, "scott", "SCOTT", "NADA")).resolves.toBeNull();
  });
});
