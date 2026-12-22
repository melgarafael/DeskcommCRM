import { describe, expect, it } from "vitest";

import { LIMITE_FILTROS, LIMITE_LINHAS, LIMITE_PADRAO_DA_GRADE, LIMITE_RESPOSTA_BYTES } from "./limites";
import { atualizarConexaoSchema, atualizarFontesSchema, criarConexaoSchema, leituraQuerySchema, MODOS_TLS, portaPadraoDoMotor } from "./schemas";

const VALIDO = {
  label: "Postgres do outro CRM",
  host: "db.exemplo.com",
  database_name: "outro_crm",
  username: "leitor",
  password: "segredo",
};

describe("criarConexaoSchema", () => {
  it("aplica defaults de porta, TLS, enabled e limites de leitura", () => {
    const r = criarConexaoSchema.parse(VALIDO);
    expect(r.port).toBe(5432);
    expect(r.ssl_mode).toBe("require");
    expect(r.enabled).toBe(true);
    expect(r.max_rows).toBe(LIMITE_LINHAS.padrao);
    expect(r.max_filters).toBe(LIMITE_FILTROS.padrao);
    expect(r.max_response_bytes).toBe(LIMITE_RESPOSTA_BYTES.padrao);
  });

  it("respeita limites dentro da faixa e recusa fora dela", () => {
    const r = criarConexaoSchema.parse({ ...VALIDO, max_rows: 1500, max_filters: 60, max_response_bytes: 200000 });
    expect(r.max_rows).toBe(1500);
    expect(r.max_filters).toBe(60);
    expect(r.max_response_bytes).toBe(200000);

    expect(() => criarConexaoSchema.parse({ ...VALIDO, max_rows: LIMITE_LINHAS.maximo + 1 })).toThrow();
    expect(() => criarConexaoSchema.parse({ ...VALIDO, max_filters: -1 })).toThrow();
    expect(() =>
      criarConexaoSchema.parse({ ...VALIDO, max_response_bytes: LIMITE_RESPOSTA_BYTES.minimo - 1 }),
    ).toThrow();
  });

  it("recusa campo desconhecido (strict) — não aceita coluna cifrada crua", () => {
    expect(() => criarConexaoSchema.parse({ ...VALIDO, password_encrypted: "\\xaa" })).toThrow();
  });

  it("recusa label/host vazios e porta fora da faixa", () => {
    expect(() => criarConexaoSchema.parse({ ...VALIDO, label: "   " })).toThrow();
    expect(() => criarConexaoSchema.parse({ ...VALIDO, host: "" })).toThrow();
    expect(() => criarConexaoSchema.parse({ ...VALIDO, port: 70000 })).toThrow();
  });

  it("só aceita os `ssl_mode` do CHECK do banco", () => {
    for (const modo of MODOS_TLS) {
      expect(criarConexaoSchema.parse({ ...VALIDO, ssl_mode: modo }).ssl_mode).toBe(modo);
    }
    expect(() => criarConexaoSchema.parse({ ...VALIDO, ssl_mode: "allow" })).toThrow();
  });

  it("db_type ausente vira postgres; mysql e oracle passam; motor desconhecido é recusado", () => {
    expect(criarConexaoSchema.parse(VALIDO).db_type).toBe("postgres");
    expect(criarConexaoSchema.parse({ ...VALIDO, db_type: "postgres" }).db_type).toBe("postgres");
    expect(criarConexaoSchema.parse({ ...VALIDO, db_type: "mysql" }).db_type).toBe("mysql");
    expect(criarConexaoSchema.parse({ ...VALIDO, db_type: "oracle" }).db_type).toBe("oracle");
    expect(() => criarConexaoSchema.parse({ ...VALIDO, db_type: "sqlite" })).toThrow();
  });

  it("porta padrão segue o motor", () => {
    expect(portaPadraoDoMotor("postgres")).toBe(5432);
    expect(portaPadraoDoMotor("mysql")).toBe(3306);
    expect(portaPadraoDoMotor("oracle")).toBe(1521);
    expect(criarConexaoSchema.parse({ ...VALIDO, port: 15432 }).port).toBe(15432);
    expect(criarConexaoSchema.parse({ ...VALIDO, db_type: "mysql" }).port).toBe(3306);
    expect(criarConexaoSchema.parse({ ...VALIDO, db_type: "oracle" }).port).toBe(1521);
    expect(criarConexaoSchema.parse(VALIDO).port).toBe(5432);
  });
});

describe("atualizarConexaoSchema", () => {
  it("aceita patch parcial sem senha", () => {
    const r = atualizarConexaoSchema.parse({ label: "Novo nome" });
    expect(r).toEqual({ label: "Novo nome" });
  });

  it("campo desconhecido é recusado", () => {
    expect(() => atualizarConexaoSchema.parse({ nope: 1 })).toThrow();
  });

  it("recusa db_type (motor imutável: trocar de motor = apagar e criar)", () => {
    expect(() => atualizarConexaoSchema.parse({ db_type: "postgres" })).toThrow();
    expect(() => atualizarConexaoSchema.parse({ db_type: "mysql" })).toThrow();
  });
});

describe("leituraQuerySchema", () => {
  it("coage strings da querystring e usa defaults", () => {
    const r = leituraQuerySchema.parse({});
    expect(r.limit).toBe(LIMITE_PADRAO_DA_GRADE);
    expect(r.offset).toBe(0);

    const r2 = leituraQuerySchema.parse({ limit: "10", offset: "20" });
    expect(r2.limit).toBe(10);
    expect(r2.offset).toBe(20);
  });

  it("não deixa o limite passar do teto absoluto", () => {
    expect(() => leituraQuerySchema.parse({ limit: String(LIMITE_LINHAS.maximo + 1) })).toThrow();
  });
});

describe("coluna que identifica o cliente", () => {
  it("nasce sem configuração, e coluna e tipo andam juntos", () => {
    const sem = criarConexaoSchema.parse(VALIDO);
    expect(sem.customer_key_column).toBeNull();
    expect(sem.customer_key_kind).toBeNull();
    expect(
      criarConexaoSchema.parse({ ...VALIDO, customer_key_column: "telefone", customer_key_kind: "phone" })
        .customer_key_kind,
    ).toBe("phone");
    expect(criarConexaoSchema.safeParse({ ...VALIDO, customer_key_column: "telefone" }).success).toBe(false);
    expect(criarConexaoSchema.safeParse({ ...VALIDO, customer_key_kind: "cpf", customer_key_column: "x" }).success).toBe(
      false,
    );
  });

  it("no PATCH, um sem o outro é recusado; os dois null desligam", () => {
    expect(atualizarConexaoSchema.safeParse({ customer_key_kind: "email" }).success).toBe(false);
    expect(
      atualizarConexaoSchema.safeParse({ customer_key_column: null, customer_key_kind: null }).success,
    ).toBe(true);
    expect(atualizarConexaoSchema.safeParse({ label: "x" }).success).toBe(true);
  });
});

describe("fontes liberadas não passam pelos schemas da conexão", () => {
  it("criarConexaoSchema recusa corpo com source_mode ou sources", () => {
    expect(criarConexaoSchema.safeParse({ ...VALIDO, source_mode: "list" }).success).toBe(false);
    expect(criarConexaoSchema.safeParse({ ...VALIDO, sources: [] }).success).toBe(false);
  });

  it("atualizarConexaoSchema recusa corpo com source_mode ou sources", () => {
    expect(atualizarConexaoSchema.safeParse({ source_mode: "list", sources: [] }).success).toBe(false);
    expect(atualizarConexaoSchema.safeParse({ sources: [] }).success).toBe(false);
  });
});

describe("atualizarFontesSchema", () => {
  const FONTE_VALIDA = { schema: "public", tabela: "clientes", colunas: null, descricao: "" };

  it("aceita modo e lista válidos", () => {
    const r = atualizarFontesSchema.parse({ source_mode: "list", sources: [FONTE_VALIDA] });
    expect(r).toEqual({ source_mode: "list", sources: [FONTE_VALIDA] });
  });

  it("recusa mais de 200 fontes", () => {
    const fontes = Array.from({ length: 201 }, (_, i) => ({ ...FONTE_VALIDA, tabela: `t${i}` }));
    expect(atualizarFontesSchema.safeParse({ source_mode: "list", sources: fontes }).success).toBe(false);
  });

  it("recusa descricao com mais de 300 caracteres", () => {
    const fontes = [{ ...FONTE_VALIDA, descricao: "x".repeat(301) }];
    expect(atualizarFontesSchema.safeParse({ source_mode: "list", sources: fontes }).success).toBe(false);
  });

  it("recusa colunas com mais de 200 nomes", () => {
    const colunas = Array.from({ length: 201 }, (_, i) => `c${i}`);
    const fontes = [{ ...FONTE_VALIDA, colunas }];
    expect(atualizarFontesSchema.safeParse({ source_mode: "list", sources: fontes }).success).toBe(false);
  });

  it("recusa sources que não é array", () => {
    expect(atualizarFontesSchema.safeParse({ source_mode: "list", sources: "lixo" }).success).toBe(false);
  });

  it("recusa chave desconhecida no corpo", () => {
    expect(
      atualizarFontesSchema.safeParse({ source_mode: "list", sources: [], outra: 1 }).success,
    ).toBe(false);
  });
});

describe("criarConexaoSchema — service name do Oracle", () => {
  const ORACLE = { ...VALIDO, db_type: "oracle" as const, database_name: "ORCLPDB1" };

  it("aceita service names reais", () => {
    for (const database_name of ["ORCLPDB1", "orcl.exemplo.com", "svc_1$#-a"]) {
      expect(criarConexaoSchema.safeParse({ ...ORACLE, database_name }).success).toBe(true);
    }
  });

  it.each(["ORCL?x", 'OR"CL', "ORCL)", "ORCL(", "ORCL/x", "OR CL"])(
    "recusa %j com o erro no campo database_name",
    (database_name) => {
      const r = criarConexaoSchema.safeParse({ ...ORACLE, database_name });
      expect(r.success).toBe(false);
      expect(!r.success && r.error.flatten().fieldErrors.database_name?.[0]).toContain("service name");
    },
  );

  it("a regra é só do Oracle: o nome do banco no PostgreSQL segue livre", () => {
    expect(criarConexaoSchema.safeParse({ ...VALIDO, database_name: "meu banco?" }).success).toBe(true);
  });
});
