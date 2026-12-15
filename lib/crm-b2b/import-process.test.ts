import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { MENSAGEM_DE_CNPJ_INVALIDO } from "@/lib/crm-b2b/normalize";
import { parseImportFile } from "@/lib/planilha/ler-arquivo";

import { processCompaniesPeopleImport } from "./import-process";

vi.mock("@/lib/crm-b2b/enrich", () => ({ enrichCompanyFromBrasilApi: vi.fn() }));

type Escrita = { tabela: string; operacao: string; dados: Record<string, unknown> };
type RespostaDeEscrita = { data: null; error: { code: string; message: string } | null };
type Consulta = {
  insert(dados: Record<string, unknown>): Consulta;
  update(dados: Record<string, unknown>): Consulta;
  upsert(dados: Record<string, unknown>): Consulta;
  select(): Consulta;
  eq(): Consulta;
  is(): Consulta;
  in(): Consulta;
  maybeSingle(): Promise<{ data: Record<string, unknown> | null; error: null }>;
  single(): Promise<{ data: { id: string }; error: null }>;
  then(resolve: (valor: RespostaDeEscrita) => unknown): Promise<unknown>;
};

/** Executa o processador público inteiro; só a persistência é dublada, sem rede. */
function banco(falhasDeVinculo = 0, settingsDaOrg: Record<string, unknown> | null = null) {
  const escritas: Escrita[] = [];
  let sequencia = 0;
  const cliente = {
    from(tabela: string) {
      let error: RespostaDeEscrita["error"] = null;
      const consulta: Consulta = {
        insert(dados: Record<string, unknown>) {
          escritas.push({ tabela, operacao: "insert", dados });
          return consulta;
        },
        update(dados: Record<string, unknown>) {
          escritas.push({ tabela, operacao: "update", dados });
          return consulta;
        },
        upsert(dados: Record<string, unknown>) {
          escritas.push({ tabela, operacao: "upsert", dados });
          if (tabela === "company_people" && falhasDeVinculo > 0) {
            falhasDeVinculo -= 1;
            error = { code: "57014", message: "canceling statement due to statement timeout" };
          }
          return consulta;
        },
        select() {
          return consulta;
        },
        eq() {
          return consulta;
        },
        is() {
          return consulta;
        },
        in() {
          return consulta;
        },
        maybeSingle: async () => ({
          data: tabela === "organizations" && settingsDaOrg ? { settings: settingsDaOrg } : null,
          error: null,
        }),
        single: async () => ({ data: { id: `${tabela}-${++sequencia}` }, error: null }),
        then(resolve: (valor: RespostaDeEscrita) => unknown) {
          return Promise.resolve({ data: null, error }).then(resolve);
        },
      };
      return consulta;
    },
  } as unknown as SupabaseClient;
  return { cliente, escritas };
}

async function importar(rows: string[][], falhasDeVinculo = 0, settingsDaOrg: Record<string, unknown> | null = null) {
  const db = banco(falhasDeVinculo, settingsDaOrg);
  const resultado = await processCompaniesPeopleImport(db.cliente, {
    organizationId: "11111111-1111-4111-8111-111111111111",
    userId: "22222222-2222-4222-8222-222222222222",
    batchId: "33333333-3333-4333-8333-333333333333",
    sheet: { headers: ["Empresa", "CNPJ", "Pessoa", "Telefone"], rows },
    mapping: { company_name: "Empresa", cnpj: "CNPJ", person_name: "Pessoa", phone: "Telefone" },
    enrichCompanies: false,
  });
  return { ...db, resultado };
}

describe("importação distingue CNPJ inválido de ausente (#3497)", () => {
  it("documentos inválidos distintos com o mesmo nome falham sem criar entidades ou vínculos", async () => {
    const { resultado, escritas } = await importar([
      ["Mesma Empresa", "11.222.333/0001-00", "Pessoa A", "85999991111"],
      ["Mesma Empresa", "11222333000182", "Pessoa B", "85988881111"],
    ]);
    expect(resultado).toEqual({
      successful_rows: 0,
      failed_rows: 2,
      conflict_rows: 0,
      processed_rows: 2,
    });
    expect(escritas.filter((e) => !["import_batches", "import_rows"].includes(e.tabela))).toEqual(
      [],
    );
    const linhas = escritas.filter((e) => e.tabela === "import_rows" && e.operacao === "update");
    expect(linhas).toHaveLength(2);
    for (const { dados } of linhas) {
      expect(dados).toMatchObject({
        status: "failed",
        error: MENSAGEM_DE_CNPJ_INVALIDO,
        company_id: null,
        person_id: null,
        contact_id: null,
      });
    }
  });

  it("CNPJ em branco conserva o agrupamento por nome dentro do lote", async () => {
    const { resultado, escritas } = await importar([
      ["Mesma Empresa", "", "", ""],
      ["Mesma Empresa", "  ", "", ""],
    ]);
    expect(resultado.successful_rows).toBe(2);
    const empresas = escritas.filter((e) => e.tabela === "companies");
    expect(empresas).toHaveLength(1);
    expect(empresas[0]!.dados).not.toHaveProperty("cnpj");
  });

  it("grava no histórico o número da linha mesmo depois de um registro vazio", async () => {
    const csv = new TextEncoder().encode("Empresa;CNPJ\n\nEmpresa Alfa;12ABC34501DE36\n");
    const arquivo = await parseImportFile(csv.buffer, "empresas.csv");
    if (!arquivo.ok) throw new Error(arquivo.error);
    const { cliente, escritas } = banco();

    const resultado = await processCompaniesPeopleImport(cliente, {
      organizationId: "11111111-1111-4111-8111-111111111111",
      userId: "22222222-2222-4222-8222-222222222222",
      batchId: "33333333-3333-4333-8333-333333333333",
      sheet: arquivo.sheet,
      mapping: { company_name: "Empresa", cnpj: "CNPJ" },
      enrichCompanies: false,
    });

    expect(resultado).toMatchObject({ failed_rows: 1, processed_rows: 1 });
    const insercao = escritas.find((e) => e.tabela === "import_rows" && e.operacao === "insert");
    expect(insercao?.dados.row_number).toBe(3);
  });

  it("CNPJ válido com e sem máscara conserva dedupe e documento da empresa", async () => {
    const { resultado, escritas } = await importar([
      ["Empresa", "11.222.333/0001-81", "", ""],
      ["Empresa", "11222333000181", "", ""],
    ]);
    expect(resultado.successful_rows).toBe(2);
    const empresas = escritas.filter((e) => e.tabela === "companies");
    expect(empresas).toHaveLength(1);
    expect(empresas[0]!.dados).toMatchObject({
      organization_id: "11111111-1111-4111-8111-111111111111",
      cnpj: "11222333000181",
      normalized_cnpj: "11222333000181",
    });
  });

  /**
   * A planilha é a porta por onde o documento errado entra em lote: uma coluna
   * inteira copiada de um sistema antigo. Ela confere pela MESMA régua do
   * cadastro (`normalizeCnpj` → `isValidCnpj`), então o alfanumérico da Receita
   * passa e o DV trocado reprova a linha com o motivo escrito (#3495).
   */
  it("CNPJ alfanumérico da Receita entra normalizado em maiúsculas", async () => {
    const { resultado, escritas } = await importar([
      ["Empresa Alfa", "12.abc.345/01de-35", "", ""],
    ]);
    expect(resultado.successful_rows).toBe(1);
    const empresas = escritas.filter((e) => e.tabela === "companies");
    expect(empresas).toHaveLength(1);
    expect(empresas[0]!.dados).toMatchObject({
      cnpj: "12ABC34501DE35",
      normalized_cnpj: "12ABC34501DE35",
    });
  });

  it("CNPJ alfanumérico com o DV errado falha a linha sem criar empresa", async () => {
    const { resultado, escritas } = await importar([["Empresa Alfa", "12ABC34501DE36", "", ""]]);
    expect(resultado.failed_rows).toBe(1);
    expect(escritas.filter((e) => e.tabela === "companies")).toEqual([]);
    const linhas = escritas.filter((e) => e.tabela === "import_rows" && e.operacao === "update");
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.dados).toMatchObject({
      status: "failed",
      error:
        "CNPJ inválido: confira as 12 posições (dígitos ou letras) e os 2 dígitos verificadores.",
    });
  });
});

describe("vínculo entre empresa e pessoa na importação", () => {
  const linha = ["Empresa", "11222333000181", "Pessoa A", ""];

  it("registra a falha de vínculo no histórico da linha e no total do lote", async () => {
    const { resultado, escritas } = await importar([linha], 1);

    expect(resultado).toEqual({
      successful_rows: 0,
      failed_rows: 1,
      conflict_rows: 0,
      processed_rows: 1,
    });
    expect(
      escritas.find((e) => e.tabela === "import_rows" && e.operacao === "update")?.dados,
    ).toMatchObject({
      status: "failed",
      error: "Falha ao vincular a pessoa à empresa.",
      company_id: "companies-2",
      person_id: "people-3",
    });
    expect(escritas.at(-1)?.dados).toMatchObject({
      status: "completed",
      successful_rows: 0,
      failed_rows: 1,
    });
  });

  it("tenta o vínculo na próxima linha com os mesmos IDs e reutiliza o vínculo confirmado", async () => {
    const { resultado, escritas } = await importar([linha, linha, linha], 1);

    expect(
      escritas.filter((e) => e.tabela === "companies" && e.operacao === "insert"),
    ).toHaveLength(1);
    expect(escritas.filter((e) => e.tabela === "people" && e.operacao === "insert")).toHaveLength(
      1,
    );
    const vinculos = escritas.filter((e) => e.tabela === "company_people");
    expect(vinculos).toHaveLength(2);
    expect(vinculos[1]).toEqual(vinculos[0]);
    expect(
      escritas
        .filter((e) => e.tabela === "import_rows" && e.operacao === "update")
        .map((e) => e.dados.status),
    ).toEqual(["failed", "success", "success"]);
    expect(resultado).toMatchObject({ successful_rows: 2, failed_rows: 1, processed_rows: 3 });
  });
});

describe("importação com a prévia (A23, #4888): só a linha `nova` grava", () => {
  it("já existe, conflito, repetida, sem telefone e inválida não criam nada e ficam no lote com o motivo", async () => {
    const db = banco();
    const veredito = (rowNumber: number, status: "nova" | "ja_existe" | "conflito" | "repetida" | "sem_telefone" | "invalida", motivo: string | null) =>
      [rowNumber, { rowNumber, status, motivo }] as const;
    const resultado = await processCompaniesPeopleImport(db.cliente, {
      organizationId: "11111111-1111-4111-8111-111111111111",
      userId: "22222222-2222-4222-8222-222222222222",
      batchId: "33333333-3333-4333-8333-333333333333",
      sheet: {
        headers: ["Empresa", "CNPJ", "Pessoa", "Telefone"],
        rows: [
          ["Acme", "", "Nova", "85999990001"],
          ["Acme", "", "Existente", "85999990002"],
          ["Acme", "", "Conflito", "85999990003"],
          ["Acme", "", "Repetida", "85999990001"],
          ["Acme", "", "Sem fone", ""],
          ["Acme", "", "Ruim", "1"],
        ],
      },
      mapping: { company_name: "Empresa", cnpj: "CNPJ", person_name: "Pessoa", phone: "Telefone" },
      enrichCompanies: false,
      classificacao: new Map([
        veredito(2, "nova", null),
        veredito(3, "ja_existe", "Já existe um contato com este celular ou e-mail."),
        veredito(4, "conflito", "Mesmo celular ou e-mail da linha 2, com dados diferentes."),
        veredito(5, "repetida", "Repetida: idêntica à linha 2."),
        veredito(6, "sem_telefone", "Linha sem telefone: não entra na importação."),
        veredito(7, "invalida", "Telefone inválido."),
      ]),
    });

    // 1 grava; 3 viram conflito; 2 viram falha.
    expect(resultado).toEqual({ successful_rows: 1, failed_rows: 2, conflict_rows: 3, processed_rows: 6 });

    // Só a linha nova criou empresa, pessoa e contato (uma de cada).
    const criadas = (tabela: string) => db.escritas.filter((e) => e.tabela === tabela && e.operacao === "insert");
    expect(criadas("companies")).toHaveLength(1);
    expect(criadas("people")).toHaveLength(1);
    expect(criadas("contacts")).toHaveLength(1);
    expect(criadas("people")[0]?.dados.full_name).toBe("Nova");

    // As que ficaram de fora guardam o motivo no histórico da linha.
    const atualizacoes = db.escritas.filter((e) => e.tabela === "import_rows" && e.operacao === "update");
    expect(atualizacoes.map((a) => a.dados.status)).toEqual(expect.arrayContaining(["conflict", "failed", "success"]));
    expect(atualizacoes.some((a) => a.dados.error === "Já existe um contato com este celular ou e-mail.")).toBe(true);
  });

  it("a linha anexada à empresa que já existe GRAVA (a prévia só avisou; a pessoa e o contato são novos)", async () => {
    const db = banco();
    const resultado = await processCompaniesPeopleImport(db.cliente, {
      organizationId: "11111111-1111-4111-8111-111111111111",
      userId: "22222222-2222-4222-8222-222222222222",
      batchId: "33333333-3333-4333-8333-333333333333",
      sheet: {
        headers: ["Empresa", "CNPJ", "Pessoa", "Telefone"],
        rows: [["Acme", "11.222.333/0001-81", "Pessoa nova", "85999990009"]],
      },
      mapping: { company_name: "Empresa", cnpj: "CNPJ", person_name: "Pessoa", phone: "Telefone" },
      enrichCompanies: false,
      classificacao: new Map([
        [2, { rowNumber: 2, status: "anexada" as const, motivo: "Empresa já cadastrada com este CNPJ." }],
      ]),
    });

    expect(resultado).toEqual({ successful_rows: 1, failed_rows: 0, conflict_rows: 0, processed_rows: 1 });
    const criadas = (tabela: string) => db.escritas.filter((e) => e.tabela === tabela && e.operacao === "insert");
    expect(criadas("people")).toHaveLength(1);
    expect(criadas("contacts")).toHaveLength(1);
  });
});

describe("etiqueta de contato novo na importação (A31)", () => {
  const linhas = [
    ["Acme", "", "Ana", "85999990001"],
    ["Acme", "", "Beto", "85999990002"],
  ];
  const insercoes = (db: { escritas: Escrita[] }) => db.escritas.filter((e) => e.tabela === "contacts" && e.operacao === "insert");

  it("com a opção ligada, o contato nasce com a etiqueta NO INSERT (aparada e em minúscula), sem UPDATE depois", async () => {
    const db = await importar(linhas, 0, { crm: { tag_de_contato_novo: "  Novo " } });
    expect(insercoes(db)).toHaveLength(2);
    expect(insercoes(db).every((e) => JSON.stringify(e.dados.tags) === JSON.stringify(["novo"]))).toBe(true);
    expect(db.escritas.some((e) => e.tabela === "contacts" && e.operacao === "update")).toBe(false);
  });

  it("com a opção desligada ou lixo no settings, o INSERT não leva `tags` (como antes)", async () => {
    for (const settings of [null, { crm: {} }, { crm: { tag_de_contato_novo: 7 } }, { crm: { tag_de_contato_novo: "  " } }]) {
      const db = await importar(linhas, 0, settings);
      expect(insercoes(db)).toHaveLength(2);
      expect(insercoes(db).some((e) => "tags" in e.dados)).toBe(false);
    }
  });
});
