import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { criarPool } = vi.hoisted(() => ({ criarPool: vi.fn() }));

vi.mock("oracledb", () => ({
  default: { createPool: criarPool, getConnection: vi.fn(), OUT_FORMAT_OBJECT: 4002 },
}));

import { criarDialetoOracle } from "./dialeto";
import { fecharTodosOsPoolsOracle } from "./conexao";
import type { ConexaoExterna } from "../../types";

function conexao(): ConexaoExterna {
  return {
    id: "conn-oracle-1",
    organizationId: "org-1",
    dbType: "oracle",
    label: "Apollo",
    host: "db.exemplo.com",
    port: 1521,
    database: "ORCLPDB1",
    username: "scott",
    password: "segredo",
    sslMode: "require",
    maxRows: 200,
    maxFilters: 20,
    maxResponseBytes: 30_000,
    chaveDoCliente: null,
    sourceMode: "all",
    fontes: [],
    versao: "v1",
  };
}

interface Chamada {
  sql: string;
  binds?: unknown[];
  options?: Record<string, unknown>;
}

function montarPool() {
  const chamadas: Chamada[] = [];
  const closeConexao = vi.fn(async () => undefined);
  const closePool = vi.fn(async () => undefined);
  const execute = vi.fn(async (sql: string, binds?: unknown[], options?: Record<string, unknown>) => {
    chamadas.push({ sql, binds, options });
    if (sql.startsWith("select")) return { rows: [{ ID: 1 }], metaData: [{ name: "ID" }] };
    return {};
  });
  criarPool.mockResolvedValue({
    getConnection: async () => ({ execute, close: closeConexao }),
    close: closePool,
  });
  return { chamadas, closeConexao, closePool };
}

beforeEach(async () => {
  await fecharTodosOsPoolsOracle();
  criarPool.mockReset();
});

afterEach(async () => {
  await fecharTodosOsPoolsOracle();
});

describe("criarDialetoOracle", () => {
  it("lê com SET TRANSACTION READ ONLY antes do SELECT e paginação OFFSET/FETCH", async () => {
    const { chamadas, closeConexao } = montarPool();
    const dialeto = criarDialetoOracle(conexao(), { modo: "all", fontes: [] });

    const r = await dialeto.lerTabela(
      { schema: "SCOTT", tabela: "PEDIDOS", colunas: ["ID"], filtros: [], limite: 5, offset: 0 },
      new Set(["ID"]),
    );

    expect(r.linhas).toEqual([{ ID: 1 }]);
    expect(chamadas.map((c) => c.sql)).toEqual([
      "SET TRANSACTION READ ONLY",
      'select "ID" from "SCOTT"."PEDIDOS" offset 0 rows fetch next 5 rows only',
      "COMMIT",
    ]);
    const consulta = chamadas[1]!;
    expect(consulta.binds).toEqual([]);
    expect(consulta.options).toEqual({ outFormat: 4002 });
    expect(closeConexao).toHaveBeenCalledTimes(1);
  });

  it("receitas respondem receita_nao_suportada_no_motor, como o PostgreSQL", async () => {
    montarPool();
    const dialeto = criarDialetoOracle(conexao(), { modo: "all", fontes: [] });
    expect(() => dialeto.schemaDasReceitas()).toThrow("receita_nao_suportada_no_motor");
    await expect(
      dialeto.executarReceita(
        { sql: "select 1 from dual", valores: [], tabelas: [], colunasPorTabela: {} },
        { limiteMax: 10 },
      ),
    ).rejects.toThrow("receita_nao_suportada_no_motor");
  });
});
