import { beforeEach, describe, expect, it, vi } from "vitest";

const { consultarMock } = vi.hoisted(() => ({ consultarMock: vi.fn() }));
vi.mock("./conexao", () => ({ consultarOracle: consultarMock }));

import { lerTabelaOracle } from "./leitura";
import type { PoolOracle } from "./conexao";

const POOL = {} as PoolOracle;

beforeEach(() => consultarMock.mockReset());

describe("lerTabelaOracle", () => {
  it("monta SELECT com aspas duplas, binds :n e paginação OFFSET/FETCH para o owner", async () => {
    consultarMock.mockResolvedValue({
      rows: [{ ID: 1, CLIENTE: "João", BLOB: Buffer.from([1, 2]) }],
      fields: [{ name: "ID" }, { name: "CLIENTE" }, { name: "BLOB" }],
    });
    const r = await lerTabelaOracle(
      POOL,
      "scott",
      {
        schema: "SCOTT",
        tabela: "PEDIDOS",
        colunas: ["ID", "CLIENTE", "BLOB"],
        filtros: [
          { coluna: "CLIENTE", operador: "contem", valor: "João" },
          { coluna: "ID", operador: "eq", valor: 7 },
        ],
        ordem: { coluna: "ID", desc: true },
        limite: 10,
        offset: 20,
      },
      new Set(["ID", "CLIENTE", "BLOB"]),
    );

    const [poolUsado, sql, values] = consultarMock.mock.calls[0]!;
    expect(poolUsado).toBe(POOL);
    expect(sql).toContain('select "ID", "CLIENTE", "BLOB" from "SCOTT"."PEDIDOS"');
    expect(sql).toContain(
      `replace(lower(cast("CLIENTE" as varchar2(4000))), ' ', '') like :1 escape '\\'`,
    );
    expect(sql).toContain('"ID" = :2');
    expect(sql).toContain('order by "ID" desc');
    expect(sql).toContain("offset 20 rows fetch next 10 rows only");
    expect(sql).not.toMatch(/\blimit\b/);
    expect(values).toEqual(["%joão%", 7]);

    expect(r.colunas).toEqual(["ID", "CLIENTE", "BLOB"]);
    expect(r.linhas).toEqual([{ ID: 1, CLIENTE: "João", BLOB: "0x0102" }]);
    expect(r.limite).toBe(10);
    expect(r.offset).toBe(20);
  });

  it("recusa schema diferente do owner do usuário sem consultar o banco", async () => {
    await expect(
      lerTabelaOracle(
        POOL,
        "scott",
        { schema: "APP", tabela: "PEDIDOS", colunas: ["ID"], filtros: [], limite: 10, offset: 0 },
        new Set(["ID"]),
      ),
    ).rejects.toThrow("schema_inexistente");
    expect(consultarMock).not.toHaveBeenCalled();
  });

  it("recusa coluna fora das permitidas sem consultar o banco", async () => {
    await expect(
      lerTabelaOracle(
        POOL,
        "scott",
        { schema: "SCOTT", tabela: "PEDIDOS", colunas: ["SENHA"], filtros: [], limite: 10, offset: 0 },
        new Set(["ID"]),
      ),
    ).rejects.toThrow("coluna_inexistente:SENHA");
    expect(consultarMock).not.toHaveBeenCalled();
  });

  it("paginação padrão do pedido respeita limite máximo e começa em offset 0", async () => {
    consultarMock.mockResolvedValue({ rows: [], fields: [] });
    await lerTabelaOracle(
      POOL,
      "scott",
      { schema: "SCOTT", tabela: "V", colunas: [], filtros: [], limite: 9999, offset: -5 },
      new Set(["ID"]),
      { limiteMax: 25 },
    );
    const sql = String(consultarMock.mock.calls[0]![1]);
    expect(sql).toContain("offset 0 rows fetch next 25 rows only");
  });
});
