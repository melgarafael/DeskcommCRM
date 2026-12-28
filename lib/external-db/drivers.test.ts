import { beforeEach, describe, expect, it, vi } from "vitest";

const { obterPoolMock, testarPg, fecharPg, fecharTodosPg } = vi.hoisted(() => ({
  obterPoolMock: vi.fn(() => ({ marca: "pool" })),
  testarPg: vi.fn(async () => ({ ok: true as const })),
  fecharPg: vi.fn(async () => undefined),
  fecharTodosPg: vi.fn(async () => undefined),
}));

vi.mock("./conexao", () => ({
  obterPool: obterPoolMock,
  testarConexao: testarPg,
  fecharPool: fecharPg,
  fecharTodosOsPools: fecharTodosPg,
}));

const { criarDialetoMysqlMock, testarMysql, fecharMysql, fecharTodosMysql } = vi.hoisted(() => ({
  criarDialetoMysqlMock: vi.fn(() => ({ marca: "dialeto-mysql" })),
  testarMysql: vi.fn(async () => ({ ok: true as const, aviso: "cuidado" })),
  fecharMysql: vi.fn(async () => undefined),
  fecharTodosMysql: vi.fn(async () => undefined),
}));
vi.mock("./dialetos/mysql/dialeto", () => ({ criarDialetoMysql: criarDialetoMysqlMock }));
vi.mock("./dialetos/mysql/conexao", () => ({
  testarConexaoMysql: testarMysql,
  fecharPoolMysql: fecharMysql,
  fecharTodosOsPoolsMysql: fecharTodosMysql,
}));

const { criarDialetoOracleMock, testarOracle, fecharOracle, fecharTodosOracle } = vi.hoisted(() => ({
  criarDialetoOracleMock: vi.fn(() => ({ marca: "dialeto-oracle" })),
  testarOracle: vi.fn(async () => ({ ok: true as const, aviso: "aviso-oracle" })),
  fecharOracle: vi.fn(async () => undefined),
  fecharTodosOracle: vi.fn(async () => undefined),
}));
vi.mock("./dialetos/oracle/dialeto", () => ({ criarDialetoOracle: criarDialetoOracleMock }));
vi.mock("./dialetos/oracle/conexao", () => ({
  testarConexaoOracle: testarOracle,
  fecharPoolOracle: fecharOracle,
  fecharTodosOsPoolsOracle: fecharTodosOracle,
}));

import { abrirDialeto, driverDe, fecharPool, fecharTodosOsPools, testarConexao } from "./drivers";
import type { ConexaoExterna } from "./types";

const CONEXAO: ConexaoExterna = {
  id: "conn-1",
  organizationId: "org-1",
  dbType: "postgres",
  label: "Outro CRM",
  host: "db.exemplo.com",
  port: 5432,
  database: "outro_crm",
  username: "leitor",
  password: "segredo",
  sslMode: "require",
  maxRows: 200,
  maxFilters: 20,
  maxResponseBytes: 30_000,
  chaveDoCliente: null,
  sourceMode: "all",
  fontes: [],
  versao: "2026-10-08T00:00:00.000Z",
};

beforeEach(() => {
  obterPoolMock.mockClear();
  testarPg.mockClear();
  fecharPg.mockClear();
  fecharTodosPg.mockClear();
  criarDialetoMysqlMock.mockClear();
  testarMysql.mockClear();
  fecharMysql.mockClear();
  fecharTodosMysql.mockClear();
  criarDialetoOracleMock.mockClear();
  testarOracle.mockClear();
  fecharOracle.mockClear();
  fecharTodosOracle.mockClear();
});

describe("registro de drivers", () => {
  it("abrirDialeto (postgres) devolve o dialeto de leitura ligado ao pool da conexão", () => {
    const dialeto = abrirDialeto(CONEXAO);
    expect(obterPoolMock).toHaveBeenCalledTimes(1);
    expect(obterPoolMock).toHaveBeenCalledWith(CONEXAO);
    for (const metodo of ["listarTabelas", "colunasDaTabela", "lerTabela", "catalogoCompleto"] as const) {
      expect(typeof dialeto[metodo]).toBe("function");
    }
  });

  it("a regra de fontes vem da conexão: em modo lista, fonte fora da lista nem chega ao banco", async () => {
    const dialeto = abrirDialeto({ ...CONEXAO, sourceMode: "list", fontes: [] });
    // O pool de mentira não tem `connect`: se o dialeto consultasse o banco, isto lançaria TypeError.
    await expect(dialeto.colunasDaTabela("public", "pedidos")).resolves.toBeNull();
  });

  it("testarConexao delega ao driver da conexão", async () => {
    await expect(testarConexao(CONEXAO)).resolves.toEqual({ ok: true });
    expect(testarPg).toHaveBeenCalledWith(CONEXAO);
  });

  it("fecharPool delega ao driver instalado", async () => {
    await fecharPool("conn-1");
    expect(fecharPg).toHaveBeenCalledWith("conn-1");
  });

  it("fecharTodosOsPools delega ao driver instalado", async () => {
    await fecharTodosOsPools();
    expect(fecharTodosPg).toHaveBeenCalledTimes(1);
  });

  it("abrirDialeto de uma conexão mysql chama criarDialetoMysql com a conexão e a regra, sem tocar no pool do PostgreSQL", () => {
    const dialeto = abrirDialeto({ ...CONEXAO, dbType: "mysql" });
    expect(dialeto).toEqual({ marca: "dialeto-mysql" });
    expect(criarDialetoMysqlMock).toHaveBeenCalledWith({ ...CONEXAO, dbType: "mysql" }, { modo: "all", fontes: [] });
    expect(obterPoolMock).not.toHaveBeenCalled();
  });

  it("testarConexao de uma conexão mysql devolve o que o driver devolveu, com aviso, sem chamar o teste do PostgreSQL", async () => {
    await expect(testarConexao({ ...CONEXAO, dbType: "mysql" })).resolves.toEqual({ ok: true, aviso: "cuidado" });
    expect(testarMysql).toHaveBeenCalledWith({ ...CONEXAO, dbType: "mysql" });
    expect(testarPg).not.toHaveBeenCalled();
  });

  it("abrirDialeto de uma conexão oracle chama criarDialetoOracle com a conexão e a regra, sem tocar no pool do PostgreSQL", () => {
    const dialeto = abrirDialeto({ ...CONEXAO, dbType: "oracle" });
    expect(dialeto).toEqual({ marca: "dialeto-oracle" });
    expect(criarDialetoOracleMock).toHaveBeenCalledWith(
      { ...CONEXAO, dbType: "oracle" },
      { modo: "all", fontes: [] },
    );
    expect(obterPoolMock).not.toHaveBeenCalled();
  });

  it("testarConexao de uma conexão oracle devolve o que o driver devolveu, com aviso", async () => {
    await expect(testarConexao({ ...CONEXAO, dbType: "oracle" })).resolves.toEqual({
      ok: true,
      aviso: "aviso-oracle",
    });
    expect(testarOracle).toHaveBeenCalledWith({ ...CONEXAO, dbType: "oracle" });
    expect(testarPg).not.toHaveBeenCalled();
  });

  it("fecharPool chama o fechamento dos TRÊS motores", async () => {
    await fecharPool("conn-1");
    expect(fecharPg).toHaveBeenCalledWith("conn-1");
    expect(fecharMysql).toHaveBeenCalledWith("conn-1");
    expect(fecharOracle).toHaveBeenCalledWith("conn-1");
  });

  it("fecharTodosOsPools chama o fechamento dos TRÊS motores", async () => {
    await fecharTodosOsPools();
    expect(fecharTodosPg).toHaveBeenCalledTimes(1);
    expect(fecharTodosMysql).toHaveBeenCalledTimes(1);
    expect(fecharTodosOracle).toHaveBeenCalledTimes(1);
  });

  it("driverDe('mysql') e driverDe('oracle') NÃO lançam (os drivers estão instalados)", () => {
    expect(() => driverDe("mysql")).not.toThrow();
    expect(() => driverDe("oracle")).not.toThrow();
  });
});
