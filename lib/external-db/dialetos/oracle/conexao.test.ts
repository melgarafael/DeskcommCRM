import { beforeEach, describe, expect, it, vi } from "vitest";

const { criarPool, obterConexao } = vi.hoisted(() => ({
  criarPool: vi.fn(),
  obterConexao: vi.fn(),
}));

vi.mock("oracledb", () => ({
  default: { createPool: criarPool, getConnection: obterConexao, OUT_FORMAT_OBJECT: 4002 },
}));

import {
  CALL_TIMEOUT_MS,
  ServiceNameOracleInvalido,
  configOracle,
  consultarOracle,
  credenciaisOracle,
  fecharPoolOracle,
  fecharTodosOsPoolsOracle,
  obterPoolOracle,
  stringDeConexaoOracle,
  testarConexaoOracle,
  type ConexaoOracle,
  type PoolOracle,
} from "./conexao";
import type { ConexaoExterna } from "../../types";

function conexao(extra: Partial<ConexaoExterna> = {}): ConexaoExterna {
  return {
    id: "conn-1",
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
    ...extra,
  };
}

interface Chamada {
  sql: string;
  binds?: unknown[];
  options?: Record<string, unknown>;
}

function conexaoFalsa(opcoes: { falhaNaConsulta?: boolean; falhaPrivilegio?: boolean } = {}) {
  const chamadas: Chamada[] = [];
  const execute = vi.fn(
    async (sql: string, binds?: unknown[], options?: Record<string, unknown>) => {
      chamadas.push({ sql, binds, options });
      if (opcoes.falhaPrivilegio && /USER_TAB_PRIVS/i.test(sql)) throw new Error("ORA-01031: privilege denied");
      if (opcoes.falhaNaConsulta && sql.startsWith("select")) throw new Error("falhou");
      if (sql.startsWith("select")) return { rows: [{ ID: 1 }], metaData: [{ name: "ID" }] };
      return {};
    },
  );
  const close = vi.fn(async () => undefined);
  return { conexao: { execute, close } as unknown as ConexaoOracle, chamadas, execute, close };
}

function poolFalso(conexao: ConexaoOracle): PoolOracle {
  return { getConnection: async () => conexao, close: async () => undefined };
}

beforeEach(async () => {
  await fecharTodosOsPoolsOracle();
  criarPool.mockReset();
  obterConexao.mockReset();
});

describe("configOracle / string de conexão", () => {
  it("monta host:porta/service_name com database_name como service name e porta 1521", () => {
    expect(stringDeConexaoOracle(conexao({ sslMode: "disable" }))).toBe("db.exemplo.com:1521/ORCLPDB1");
    expect(credenciaisOracle(conexao())).toEqual({
      user: "scott",
      password: "segredo",
      connectString: "tcps://db.exemplo.com:1521/ORCLPDB1",
      connectTimeout: 5,
    });
    expect(configOracle(conexao())).toEqual({
      user: "scott",
      password: "segredo",
      connectString: "tcps://db.exemplo.com:1521/ORCLPDB1",
      connectTimeout: 5,
      poolMin: 0,
      poolMax: 2,
      poolTimeout: 30,
    });
  });

  it("TLS: só 'disable' fala TCP puro; todo outro modo vira tcps://", () => {
    expect(stringDeConexaoOracle(conexao({ sslMode: "disable" }))).toBe("db.exemplo.com:1521/ORCLPDB1");
    for (const sslMode of ["prefer", "require", "verify-ca", "verify-full"] as const) {
      expect(stringDeConexaoOracle(conexao({ sslMode }))).toBe("tcps://db.exemplo.com:1521/ORCLPDB1");
    }
  });

  it("host IPv6 vai entre colchetes", () => {
    expect(stringDeConexaoOracle(conexao({ host: "2001:db8::5", sslMode: "disable" }))).toBe(
      "[2001:db8::5]:1521/ORCLPDB1",
    );
    expect(stringDeConexaoOracle(conexao({ host: "2001:db8::5" }))).toBe("tcps://[2001:db8::5]:1521/ORCLPDB1");
  });

  it("service names reais passam", () => {
    for (const database of ["ORCLPDB1", "orcl.exemplo.com", "XE", "svc_1$#-a"]) {
      expect(() => stringDeConexaoOracle(conexao({ database }))).not.toThrow();
    }
  });

  it.each(["ORCL?x", 'OR"CL', "ORCL)", "ORCL(", "ORCL/x", "OR CL", ".ORCL", ""])(
    "service name fora do vocabulário é recusado: %j",
    (database) => {
      expect(() => stringDeConexaoOracle(conexao({ database }))).toThrow(ServiceNameOracleInvalido);
    },
  );
});

describe("service name inválido não chega ao driver", () => {
  it("o teste de conexão devolve erro sem abrir conexão", async () => {
    const r = await testarConexaoOracle(conexao({ database: "ORCL?x" }));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.erro).toContain("service name");
    expect(obterConexao).not.toHaveBeenCalled();
  });

  it("o pool é recusado sem criar pool", async () => {
    await expect(obterPoolOracle(conexao({ database: "ORCL(x" }))).rejects.toBeInstanceOf(ServiceNameOracleInvalido);
    expect(criarPool).not.toHaveBeenCalled();
  });
});

describe("tempo máximo", () => {
  it("pool e teste levam connectTimeout de 5 s", () => {
    expect(configOracle(conexao()).connectTimeout).toBe(5);
    expect(credenciaisOracle(conexao()).connectTimeout).toBe(5);
  });

  it("a conexão emprestada recebe callTimeout de 10 s ANTES da primeira ida ao banco", async () => {
    const falsa = conexaoFalsa();
    let tetoNaPrimeira: unknown;
    falsa.execute.mockImplementationOnce(async () => {
      tetoNaPrimeira = (falsa.conexao as ConexaoOracle).callTimeout;
      return {};
    });
    await consultarOracle(poolFalso(falsa.conexao), "select 1 from dual", []);
    expect(CALL_TIMEOUT_MS).toBe(10_000);
    expect(tetoNaPrimeira).toBe(10_000);
  });

  it("a conexão descartável do teste também recebe callTimeout de 10 s antes do SELECT 1", async () => {
    let tetoNoSelect: unknown;
    const cliente: { callTimeout?: number; execute: (sql: string) => Promise<unknown>; close: () => Promise<void> } = {
      execute: async (sql: string) => {
        if (sql === "SELECT 1 FROM DUAL") tetoNoSelect = cliente.callTimeout;
        return { rows: [] };
      },
      close: async () => undefined,
    };
    obterConexao.mockResolvedValue(cliente);
    await testarConexaoOracle(conexao());
    expect(tetoNoSelect).toBe(10_000);
    expect(obterConexao).toHaveBeenCalledWith(expect.objectContaining({ connectTimeout: 5 }));
  });
});

describe("obterPoolOracle — cache e invalidação", () => {
  it("a mesma conexão devolve o mesmo pool; versão ou credencial nova derrubam o antigo", async () => {
    const fechar = vi.fn(async () => undefined);
    criarPool.mockImplementation(async () => ({ getConnection: vi.fn(), close: fechar }));
    const a = await obterPoolOracle(conexao());
    expect(await obterPoolOracle(conexao())).toBe(a);
    expect(criarPool).toHaveBeenCalledTimes(1);
    expect(criarPool).toHaveBeenCalledWith(configOracle(conexao()));

    const b = await obterPoolOracle(conexao({ versao: "v2" }));
    expect(b).not.toBe(a);
    await vi.waitFor(() => expect(fechar).toHaveBeenCalledTimes(1));

    await fecharPoolOracle("conn-1");
    expect(fechar).toHaveBeenCalledTimes(2);
  });
});

describe("consultarOracle — somente leitura, a cada empréstimo", () => {
  it("abre SET TRANSACTION READ ONLY, executa com binds posicionais e confirma", async () => {
    const falsa = conexaoFalsa();
    const pool = poolFalso(falsa.conexao);
    const r = await consultarOracle(pool, "select * from t where x = :1", ["a", undefined]);
    expect(falsa.chamadas).toEqual([
      { sql: "SET TRANSACTION READ ONLY", binds: undefined, options: undefined },
      { sql: "select * from t where x = :1", binds: ["a", null], options: { outFormat: 4002 } },
      { sql: "COMMIT", binds: undefined, options: undefined },
    ]);
    expect(r.rows).toEqual([{ ID: 1 }]);
    expect(r.fields).toEqual([{ name: "ID" }]);
    expect(falsa.close).toHaveBeenCalledTimes(1);
  });

  it("falha na consulta: desfaz a transação, não confirma e SEMPRE fecha o empréstimo", async () => {
    const falsa = conexaoFalsa({ falhaNaConsulta: true });
    const pool = poolFalso(falsa.conexao);
    await expect(consultarOracle(pool, "select 1 from dual", [])).rejects.toThrow("falhou");
    const sqls = falsa.chamadas.map((c) => c.sql);
    expect(sqls).toContain("ROLLBACK");
    expect(sqls).not.toContain("COMMIT");
    expect(falsa.close).toHaveBeenCalledTimes(1);
  });
});

describe("testarConexaoOracle", () => {
  function clienteComPrivilegios(opcoes: {
    tabela?: Array<Record<string, unknown>>;
    sistema?: Array<Record<string, unknown>>;
    sessao?: Array<Record<string, unknown>>;
    falhaPrivilegio?: boolean;
  }) {
    const chamadas: string[] = [];
    const close = vi.fn(async () => undefined);
    const execute = vi.fn(async (sql: string) => {
      chamadas.push(sql);
      if (sql === "SELECT 1 FROM DUAL") return { rows: [{ 1: 1 }] };
      if (opcoes.falhaPrivilegio && /USER_TAB_PRIVS|USER_SYS_PRIVS|SESSION_PRIVS/i.test(sql)) {
        throw new Error("ORA-01031: privilege denied");
      }
      if (/USER_TAB_PRIVS/i.test(sql)) return { rows: opcoes.tabela ?? [] };
      if (/USER_SYS_PRIVS/i.test(sql)) return { rows: opcoes.sistema ?? [] };
      if (/SESSION_PRIVS/i.test(sql)) return { rows: opcoes.sessao ?? [] };
      return { rows: [] };
    });
    obterConexao.mockResolvedValue({ execute, close });
    return { chamadas, close };
  }

  it("usuário só-leitura: ok, sem aviso, SELECT 1 FROM DUAL e privilégios conferidos", async () => {
    const { chamadas, close } = clienteComPrivilegios({
      tabela: [{ privilegio: "SELECT", dono: "APP", tabela: "V", grantable: "NO" }],
      sistema: [{ privilegio: "CREATE SESSION", administrador: "NO" }],
      sessao: [{ privilegio: "CREATE SESSION" }],
    });
    await expect(testarConexaoOracle(conexao())).resolves.toEqual({ ok: true });
    expect(chamadas[0]).toBe("SELECT 1 FROM DUAL");
    expect(chamadas.some((s) => /USER_TAB_PRIVS/i.test(s))).toBe(true);
    expect(chamadas.some((s) => /USER_SYS_PRIVS/i.test(s))).toBe(true);
    expect(chamadas.some((s) => /SESSION_PRIVS/i.test(s))).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("usuário que escreve: ok COM aviso amarelo de escrita", async () => {
    clienteComPrivilegios({
      tabela: [{ privilegio: "INSERT", dono: "APP", tabela: "T", grantable: "NO" }],
      sistema: [{ privilegio: "CREATE SESSION", administrador: "NO" }],
      sessao: [{ privilegio: "CREATE SESSION" }],
    });
    const r = await testarConexaoOracle(conexao());
    expect(r.ok).toBe(true);
    expect(r.ok && r.aviso).toContain("pode escrever");
  });

  it("falha ao ler privilégios não derruba o teste: ok com o aviso de não conferir", async () => {
    const { close } = clienteComPrivilegios({ falhaPrivilegio: true });
    const r = await testarConexaoOracle(conexao());
    expect(r.ok).toBe(true);
    expect(r.ok && r.aviso).toContain("Não consegui conferir os privilégios");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("falha ao conectar: erro curto, sem senha, e nenhuma conexão vaza", async () => {
    obterConexao.mockRejectedValue(new Error("ORA-12541: TNS:no listener\n    at ..."));
    const r = await testarConexaoOracle(conexao());
    expect(r).toEqual({ ok: false, erro: "ORA-12541: TNS:no listener" });
    expect(JSON.stringify(r)).not.toContain("segredo");
  });
});
