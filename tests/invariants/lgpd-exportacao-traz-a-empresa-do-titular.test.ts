import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { hashCpf } from "@/lib/contacts/cpf";
import { copiaDoTitular } from "@/lib/lgpd/copia-do-titular";
import { collectExportData } from "@/lib/lgpd/export-collector";
import { createAdminClient } from "@/lib/supabase/admin";
import { clienteSqlDoColetor } from "@/tests/helpers/coletor-em-sql";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
});
afterAll(() => pool.end());

const ORG = randomUUID();
const OUTRA_ORG = randomUUID();
const CPF_DO_DONO = "52998224725";
const CPF_DA_FUNCIONARIA = "11144477735";
const CPF_DO_HOMONIMO = "39053344705";
const NOME_DO_DONO = "João Carlos da Silva";
const RAZAO_DO_MEI = `JOAO CARLOS DA SILVA ${CPF_DO_DONO}`;

async function empresa(org: string, razao: string, natureza: string, cnpj: string) {
  const { rows } = await pool.query(
    `insert into companies (organization_id, legal_name, trade_name, legal_nature, cnpj, normalized_cnpj, street, phone)
     values ($1, $2, 'Silva Reparos', $3, $4, $4, 'Rua das Flores', '8133334444') returning id`,
    [org, razao, natureza, cnpj],
  );
  return rows[0].id as string;
}

async function organizacao(id: string = randomUUID()) {
  await pool.query(
    "insert into organizations (id, slug, legal_name, display_name) values ($1::uuid, $1::text, 'Loja', 'Loja')",
    [id],
  );
  return id;
}

async function pessoaComContato(
  nome: string,
  empresas: string[],
  cpf?: string,
  org: string = ORG,
) {
  const { rows } = await pool.query(
    "insert into people (organization_id, full_name) values ($1, $2) returning id",
    [org, nome],
  );
  const pessoa = rows[0].id as string;
  for (const id of empresas) {
    await pool.query(
      "insert into company_people (organization_id, company_id, person_id, job_title) values ($1, $2, $3, 'Contato')",
      [org, id, pessoa],
    );
  }
  return { pessoa, contato: await contato(nome, { pessoa, cpf, org }) };
}

// O CPF da ficha é único por organização (uniq_contacts_org_cpf): cada cenário
// que precisa de outro contato com o CPF do dono abre uma organização própria.
async function contato(
  nome: string,
  com: { pessoa?: string; empresa?: string; cpf?: string; org?: string },
) {
  const { rows } = await pool.query(
    `insert into contacts (organization_id, name, person_id, company_id, cpf_hash, cpf_encrypted)
     values ($1, $2, $3, $4, $5, case when $5::text is null then null else '\\x00'::bytea end) returning id`,
    [
      com.org ?? ORG,
      nome,
      com.pessoa ?? null,
      com.empresa ?? null,
      com.cpf ? hashCpf(com.cpf) : null,
    ],
  );
  return rows[0].id as string;
}

const exportar = (contactId: string, organizationId: string = ORG) =>
  collectExportData({
    organizationId,
    requestId: randomUUID(),
    contactId,
    externalCustomerId: null,
  });

let mei: string;
let limitada: string;

beforeAll(async () => {
  vi.mocked(createAdminClient).mockReturnValue(clienteSqlDoColetor(pool) as never);
  for (const org of [ORG, OUTRA_ORG]) await organizacao(org);
  mei = await empresa(ORG, RAZAO_DO_MEI, "Empresário (Individual)", "11222333000181");
  limitada = await empresa(ORG, NOME_DO_DONO, "Sociedade Empresária Limitada", "33547054000120");
});

describe("o titular é a empresa", () => {
  it("recebe a linha do MEI, e não a da limitada em que também está", async () => {
    const { contato: dono } = await pessoaComContato(NOME_DO_DONO, [mei, limitada], CPF_DO_DONO);
    const dados = await exportar(dono);
    expect(dados.b2b?.vinculos).toHaveLength(2);
    expect(dados.b2b?.empresas).toEqual([
      expect.objectContaining({ id: mei, legal_name: RAZAO_DO_MEI, street: "Rua das Flores" }),
    ]);

    const arquivo = copiaDoTitular(dados, "BR") as { b2b: { empresas: object[] } };
    expect(arquivo.b2b.empresas).toEqual([
      expect.objectContaining({ legal_name: RAZAO_DO_MEI, normalized_cnpj: "11222333000181" }),
    ]);
    expect(arquivo.b2b.empresas[0]).not.toHaveProperty("id");
  });

  it("recebe também quando o contato aponta direto para a empresa, sem pessoa", async () => {
    const org = await organizacao();
    const meiDaOrg = await empresa(org, RAZAO_DO_MEI, "Empresário (Individual)", "11222333000181");
    const dono = await contato(NOME_DO_DONO, { empresa: meiDaOrg, cpf: CPF_DO_DONO, org });
    const dados = await exportar(dono, org);
    expect(dados.b2b?.empresas?.map((e) => e.id)).toEqual([meiDaOrg]);
  });
});

describe("o titular é outra pessoa ligada ao mesmo MEI", () => {
  it.each([
    ["funcionária com CPF na ficha", "Maria Souza", CPF_DA_FUNCIONARIA],
    ["funcionária sem CPF na ficha", "Maria Souza", undefined],
    ["homônimo com outro CPF", NOME_DO_DONO, CPF_DO_HOMONIMO],
    ["homônimo exato sem CPF na ficha", NOME_DO_DONO, undefined],
  ])("%s: recebe o vínculo dela e nada do dono", async (_caso, nome, cpf) => {
    const { contato: terceiro } = await pessoaComContato(nome, [mei], cpf);
    const dados = await exportar(terceiro);
    expect(dados.b2b?.vinculos).toHaveLength(1);
    expect(dados.b2b).not.toHaveProperty("empresas");
    const tudo = JSON.stringify(dados);
    for (const doDono of [RAZAO_DO_MEI, CPF_DO_DONO, "11222333000181", "Rua das Flores"]) {
      expect(tudo).not.toContain(doDono);
    }
  });

  it("homônimo exato ligado a um MEI sem documento de pessoa: não recebe a empresa", async () => {
    const semDocumento = await empresa(
      ORG,
      "JOAO CARLOS DA SILVA - ME",
      "Empresário (Individual)",
      "11444777000161",
    );
    const { contato: homonimo } = await pessoaComContato(NOME_DO_DONO, [semDocumento]);
    const dados = await exportar(homonimo);
    expect(dados.b2b?.vinculos).toHaveLength(1);
    expect(dados.b2b).not.toHaveProperty("empresas");
  });

  it.each([
    ["com outro nome", "Maria Souza"],
    ["homônimo exato sem CPF na ficha", NOME_DO_DONO],
  ])("contato ligado direto à empresa, %s: não recebe a empresa", async (_caso, nome) => {
    const dados = await exportar(await contato(nome, { empresa: mei }));
    expect(dados.b2b).toBeUndefined();
  });
});

describe("isolamento entre organizações", () => {
  it("vínculo forjado para a empresa de outra organização não traz a linha dela", async () => {
    // O dono tem o CPF da razão social: o hash bate também na empresa de fora,
    // e só o filtro de organização da consulta a deixa de fora.
    const org = await organizacao();
    const meiDaOrg = await empresa(org, RAZAO_DO_MEI, "Empresário (Individual)", "11222333000181");
    const deFora = await empresa(
      OUTRA_ORG,
      RAZAO_DO_MEI,
      "Empresário (Individual)",
      "11222333000181",
    );
    const { pessoa, contato: dono } = await pessoaComContato(
      NOME_DO_DONO,
      [meiDaOrg],
      CPF_DO_DONO,
      org,
    );
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query("set local session_replication_role = replica");
      await cliente.query(
        "insert into company_people (organization_id, company_id, person_id) values ($1, $2, $3)",
        [org, deFora, pessoa],
      );
      await cliente.query("commit");
    } finally {
      cliente.release();
    }
    const dados = await exportar(dono, org);
    expect(dados.b2b?.vinculos).toHaveLength(2);
    expect(dados.b2b?.empresas?.map((e) => e.id)).toEqual([meiDaOrg]);
  });

  it("o contato pedido por outra organização não traz nada", async () => {
    const { contato: dono } = await pessoaComContato(NOME_DO_DONO, [mei]);
    expect((await exportar(dono, OUTRA_ORG)).b2b).toBeUndefined();
  });
});
