// @vitest-environment node
/**
 * Desfazer importação (A24): só sai o que o lote CRIOU e que não teve vida depois.
 * O banco é uma memória com os filtros que o código usa (`eq`, `in`); cada consulta fica
 * registrada para provar que toda leitura e todo DELETE levam `organization_id`.
 */
import { describe, expect, it } from "vitest";

import {
  DesfazerImportacaoErro,
  desfazerImportacao,
  planejarDesfazer,
  TABELAS_COM_ATIVIDADE_DO_CONTATO,
} from "@/lib/crm-b2b/import-undo";

const ORG = "22222222-2222-4222-8222-222222222222";
const LOTE = "11111111-1111-4111-8111-111111111111";
const AUTOR = "99999999-9999-4999-8999-999999999999";
const COMECO = "2026-12-16T21:00:00.000Z";
const FIM = "2026-12-16T21:00:30.000Z";
const DENTRO = "2026-12-16T21:00:10.000Z";
const ANTES = "2026-11-01T10:00:00.000Z";
const DEPOIS = "2026-12-18T10:00:00.000Z";

type Linha = Record<string, unknown>;
type Tabelas = Record<string, Linha[]>;
type ErroDoBanco = { code: string; message: string };

/** `erros`: `tabela` (leitura) ou `tabela:delete` / `tabela:update` → o erro que o banco devolve. */
function banco(tabelas: Tabelas, erros: Record<string, ErroDoBanco> = {}) {
  const consultas: Array<{ tabela: string; filtros: Array<[string, unknown]>; op: string }> = [];
  const dados: Tabelas = JSON.parse(JSON.stringify(tabelas));
  const admin = {
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      let op = "select";
      let patch: Linha | null = null;
      let limite = Infinity;
      let faixa: [number, number] | null = null;
      const aplica = () =>
        (dados[tabela] ?? []).filter((l) =>
          filtros.every(([k, v]) => {
            const [coluna, tipo] = k.split(":") as [string, string];
            return tipo === "in" ? (v as unknown[]).includes(l[coluna]) : l[coluna] === v;
          }),
        );
      const cadeia: Record<string, unknown> = {
        select: () => cadeia,
        order: () => cadeia,
        delete: () => {
          op = "delete";
          return cadeia;
        },
        update: (p: Linha) => {
          op = "update";
          patch = p;
          return cadeia;
        },
        eq: (c: string, v: unknown) => {
          filtros.push([`${c}:eq`, v]);
          return cadeia;
        },
        in: (c: string, v: unknown[]) => {
          filtros.push([`${c}:in`, v]);
          return cadeia;
        },
        limit: (n: number) => {
          limite = n;
          return cadeia;
        },
        range: (a: number, b: number) => {
          faixa = [a, b];
          return cadeia;
        },
        maybeSingle: async () => {
          consultas.push({ tabela, filtros: [...filtros], op });
          return { data: aplica()[0] ?? null, error: null };
        },
        then: (resolve: (v: unknown) => unknown) => {
          consultas.push({ tabela, filtros: [...filtros], op });
          const erro = erros[op === "select" ? tabela : `${tabela}:${op}`];
          if (erro) return Promise.resolve({ data: null, error: erro }).then(resolve);
          const achadas = aplica();
          if (op === "delete") {
            dados[tabela] = (dados[tabela] ?? []).filter((l) => !achadas.includes(l));
            return Promise.resolve({ error: null }).then(resolve);
          }
          if (op === "update") {
            for (const l of achadas) Object.assign(l, patch);
            return Promise.resolve({ error: null }).then(resolve);
          }
          const f = faixa as [number, number] | null;
          const fatia = f ? achadas.slice(f[0], f[1] + 1) : achadas.slice(0, limite);
          return Promise.resolve({ data: fatia, error: null }).then(resolve);
        },
      };
      return cadeia;
    },
  };
  return { admin: admin as never, dados, consultas };
}

const lote = (extra: Linha = {}): Linha => ({
  id: LOTE,
  organization_id: ORG,
  created_by: AUTOR,
  created_at: COMECO,
  completed_at: FIM,
  status: "completed",
  undone_at: null,
  ...extra,
});
const linha = (n: number, ids: Linha): Linha => ({ organization_id: ORG, batch_id: LOTE, row_number: n, ...ids });
const contatoNovo = (id: string, extra: Linha = {}): Linha => ({
  id,
  organization_id: ORG,
  source: "import_csv",
  source_metadata: { import_batch_id: LOTE },
  updated_at: DENTRO,
  person_id: null,
  company_id: null,
  is_merged_into: null,
  ...extra,
});
const pessoaNova = (id: string, extra: Linha = {}): Linha => ({
  id,
  organization_id: ORG,
  created_at: DENTRO,
  created_by: AUTOR,
  updated_at: DENTRO,
  ...extra,
});
const empresaNova = (id: string, extra: Linha = {}): Linha => ({
  id,
  organization_id: ORG,
  created_at: DENTRO,
  created_by: AUTOR,
  ...extra,
});

describe("desfazer importação", () => {
  it("apaga o que o lote criou e marca o lote", async () => {
    const { admin, dados } = banco({
      import_batches: [lote()],
      import_rows: [linha(2, { company_id: "e1", person_id: "p1", contact_id: "c1" })],
      contacts: [contatoNovo("c1", { person_id: "p1" })],
      people: [pessoaNova("p1")],
      companies: [empresaNova("e1")],
      company_people: [{ organization_id: ORG, company_id: "e1", person_id: "p1", created_at: DENTRO }],
    });
    const r = await desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR });
    expect(r.apagados).toEqual({ contatos: 1, pessoas: 1, empresas: 1 });
    expect(r.mantidos).toEqual([]);
    expect(dados.contacts).toEqual([]);
    expect(dados.people).toEqual([]);
    expect(dados.companies).toEqual([]);
    expect(dados.import_batches?.[0]?.undone_at).toBeTruthy();
    expect(dados.import_batches?.[0]?.undone_by).toBe(AUTOR);
  });

  it("nunca apaga a empresa e o contato que já existiam (reaproveitados pelo lote)", async () => {
    const { admin, dados } = banco({
      import_batches: [lote()],
      import_rows: [linha(2, { company_id: "e-velha", person_id: "p1", contact_id: "c-velho" })],
      contacts: [contatoNovo("c-velho", { source: "manual", source_metadata: {} })],
      people: [pessoaNova("p1")],
      companies: [empresaNova("e-velha", { created_at: ANTES })],
      company_people: [{ organization_id: ORG, company_id: "e-velha", person_id: "p1", created_at: DENTRO }],
    });
    const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
    expect(plano.empresas).toEqual([]);
    expect(plano.contatos).toEqual([]);
    expect(plano.mantidos).toEqual(
      expect.arrayContaining([
        { tipo: "empresa", id: "e-velha", motivo: "ja_existia" },
        { tipo: "contato", id: "c-velho", motivo: "ja_existia" },
      ]),
    );
    // A pessoa, essa sim, o lote criou — mas o contato antigo ficou ligado a ela: ela fica.
    expect(plano.pessoas).toEqual(["p1"]);
    await desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR });
    expect(dados.companies).toHaveLength(1);
    expect(dados.contacts).toHaveLength(1);
  });

  it("a empresa criada por outra pessoa na mesma hora não é do lote", async () => {
    const { admin } = banco({
      import_batches: [lote()],
      import_rows: [linha(2, { company_id: "e1" })],
      companies: [empresaNova("e1", { created_by: "00000000-0000-4000-8000-000000000000" })],
    });
    const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
    expect(plano.empresas).toEqual([]);
    expect(plano.mantidos).toEqual([{ tipo: "empresa", id: "e1", motivo: "ja_existia" }]);
  });

  it("contato com conversa fica, e leva a pessoa e a empresa junto", async () => {
    const { admin, dados } = banco({
      import_batches: [lote()],
      import_rows: [linha(2, { company_id: "e1", person_id: "p1", contact_id: "c1" })],
      contacts: [contatoNovo("c1", { person_id: "p1" })],
      people: [pessoaNova("p1")],
      companies: [empresaNova("e1")],
      company_people: [{ organization_id: ORG, company_id: "e1", person_id: "p1", created_at: DENTRO }],
      conversations: [{ id: "cv1", contact_id: "c1" }],
    });
    const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
    expect(plano.contatos).toEqual([]);
    expect(plano.mantidos).toEqual(
      expect.arrayContaining([
        { tipo: "contato", id: "c1", motivo: "tem_atividade" },
        { tipo: "pessoa", id: "p1", motivo: "tem_contato" },
        { tipo: "empresa", id: "e1", motivo: "tem_pessoa" },
      ]),
    );
    await desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR });
    expect(dados.contacts).toHaveLength(1);
    expect(dados.people).toHaveLength(1);
    expect(dados.companies).toHaveLength(1);
  });

  it("atividade em QUALQUER tabela da lista segura o contato", async () => {
    for (const tabela of TABELAS_COM_ATIVIDADE_DO_CONTATO) {
      const { admin } = banco({
        import_batches: [lote()],
        import_rows: [linha(2, { contact_id: "c1" })],
        contacts: [contatoNovo("c1")],
        [tabela]: [{ id: "x", contact_id: "c1" }],
      });
      const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
      expect(plano.contatos, tabela).toEqual([]);
      expect(plano.mantidos, tabela).toEqual([{ tipo: "contato", id: "c1", motivo: "tem_atividade" }]);
    }
  });

  it("um contato com muita atividade não esconde a de outro (a consulta repete)", async () => {
    const mensagens = Array.from({ length: 1500 }, (_, i) => ({ id: `m${i}`, contact_id: "c1" }));
    mensagens.push({ id: "m-fim", contact_id: "c2" });
    const { admin } = banco({
      import_batches: [lote()],
      import_rows: [linha(2, { contact_id: "c1" }), linha(3, { contact_id: "c2" })],
      contacts: [contatoNovo("c1"), contatoNovo("c2")],
      messages: mensagens,
    });
    const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
    expect(plano.contatos).toEqual([]);
    expect(plano.mantidos).toHaveLength(2);
  });

  it("o que foi editado depois do lote fica", async () => {
    const { admin } = banco({
      import_batches: [lote()],
      import_rows: [linha(2, { person_id: "p1", contact_id: "c1" })],
      contacts: [contatoNovo("c1", { updated_at: DEPOIS, person_id: "p1" })],
      people: [pessoaNova("p1", { updated_at: DEPOIS })],
    });
    const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
    expect(plano.mantidos).toEqual(
      expect.arrayContaining([
        { tipo: "contato", id: "c1", motivo: "editado_depois" },
        { tipo: "pessoa", id: "p1", motivo: "tem_contato" },
      ]),
    );
    expect(plano.contatos).toEqual([]);
  });

  it("pessoa com vínculo novo depois do lote fica", async () => {
    const { admin } = banco({
      import_batches: [lote()],
      import_rows: [linha(2, { person_id: "p1" })],
      people: [pessoaNova("p1")],
      company_people: [{ organization_id: ORG, company_id: "e9", person_id: "p1", created_at: DEPOIS }],
    });
    const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
    expect(plano.mantidos).toEqual([{ tipo: "pessoa", id: "p1", motivo: "vinculo_novo" }]);
  });

  it("tabela de módulo não instalado (42P01 / PGRST205) conta como nenhuma linha", async () => {
    const { admin, dados } = banco(
      {
        import_batches: [lote()],
        import_rows: [linha(2, { contact_id: "c1" })],
        contacts: [contatoNovo("c1")],
      },
      {
        sales: { code: "PGRST205", message: "Could not find the table 'public.sales' in the schema cache" },
        calendar_waitlist: { code: "42P01", message: 'relation "public.calendar_waitlist" does not exist' },
        email_cadence_enrollments: { code: "PGRST205", message: "Could not find the table" },
        ouvidoria_manifestacoes: { code: "42P01", message: "relation does not exist" },
      },
    );
    const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
    expect(plano.contatos).toEqual(["c1"]);
    await desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR });
    expect(dados.contacts).toEqual([]);
  });

  it("outro erro numa tabela da lista continua sendo falha (não vira 'nenhuma linha')", async () => {
    const { admin, dados } = banco(
      {
        import_batches: [lote()],
        import_rows: [linha(2, { contact_id: "c1" })],
        contacts: [contatoNovo("c1")],
      },
      { orders: { code: "42703", message: 'column "contact_id" does not exist' } },
    );
    await expect(
      desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR }),
    ).rejects.toMatchObject({ codigo: "falha" });
    expect(dados.contacts).toHaveLength(1);
  });

  it("a empresa criada pelo lote sai sem consultar coluna que não existe (amigo_connections)", async () => {
    const { admin, dados, consultas } = banco(
      {
        import_batches: [lote()],
        import_rows: [linha(2, { company_id: "e1" })],
        companies: [empresaNova("e1")],
      },
      // Como o banco real responde: a tabela não tem `company_id` (e só existe com o módulo Amigo).
      { amigo_connections: { code: "42703", message: "column amigo_connections.company_id does not exist" } },
    );
    const plano = await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE });
    expect(plano.empresas).toEqual(["e1"]);
    await desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR });
    expect(dados.companies).toEqual([]);
    expect(consultas.some((c) => c.tabela === "amigo_connections")).toBe(false);
  });

  it("falha no meio do DELETE leva no erro o que já saiu, e o lote não é marcado", async () => {
    const { admin, dados } = banco(
      {
        import_batches: [lote()],
        import_rows: [linha(2, { company_id: "e1", person_id: "p1", contact_id: "c1" })],
        contacts: [contatoNovo("c1", { person_id: "p1" })],
        people: [pessoaNova("p1")],
        companies: [empresaNova("e1")],
        company_people: [{ organization_id: ORG, company_id: "e1", person_id: "p1", created_at: DENTRO }],
      },
      { "people:delete": { code: "57014", message: "canceling statement due to statement timeout" } },
    );
    const erro = await desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR }).catch(
      (e: unknown) => e,
    );
    expect(erro).toBeInstanceOf(DesfazerImportacaoErro);
    expect(erro).toMatchObject({ codigo: "falha", apagados: { contatos: 1, pessoas: 0, empresas: 0 } });
    expect(dados.contacts).toEqual([]);
    expect(dados.people).toHaveLength(1);
    expect(dados.import_batches?.[0]?.undone_at).toBeNull();
  });

  it("recusa lote em andamento, já desfeito ou de outra organização", async () => {
    const emAndamento = banco({ import_batches: [lote({ status: "processing", completed_at: null })] });
    await expect(
      planejarDesfazer(emAndamento.admin, { organizationId: ORG, batchId: LOTE }),
    ).rejects.toMatchObject({ codigo: "em_andamento" });
    const desfeito = banco({ import_batches: [lote({ undone_at: DEPOIS })] });
    await expect(
      planejarDesfazer(desfeito.admin, { organizationId: ORG, batchId: LOTE }),
    ).rejects.toMatchObject({ codigo: "ja_desfeito" });
    const outra = banco({ import_batches: [lote()] });
    await expect(
      planejarDesfazer(outra.admin, {
        organizationId: "33333333-3333-4333-8333-333333333333",
        batchId: LOTE,
      }),
    ).rejects.toBeInstanceOf(DesfazerImportacaoErro);
  });

  it("toda leitura e todo DELETE de lote, linha, contato, pessoa e empresa filtram a organização", async () => {
    const { admin, consultas } = banco({
      import_batches: [lote()],
      import_rows: [linha(2, { company_id: "e1", person_id: "p1", contact_id: "c1" })],
      contacts: [contatoNovo("c1", { person_id: "p1" })],
      people: [pessoaNova("p1")],
      companies: [empresaNova("e1")],
      company_people: [{ organization_id: ORG, company_id: "e1", person_id: "p1", created_at: DENTRO }],
    });
    await desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR });
    const comOrg = ["import_batches", "import_rows", "contacts", "people", "companies", "company_people"];
    const semOrg = consultas.filter(
      (c) =>
        comOrg.includes(c.tabela) &&
        !c.filtros.some(([k, v]) => k === "organization_id:eq" && v === ORG),
    );
    expect(semOrg).toEqual([]);
    expect(consultas.some((c) => c.op === "delete")).toBe(true);
  });
});
