/**
 * DESFAZER UMA IMPORTAÇÃO (A24, #6656) CONTRA O POSTGRES DO BASELINE.
 *
 * Quem apaga é `public.fn_importacao_desfazer(org, lote, ator, apagar)`, numa transação só:
 * trava o lote, trava as fichas do lote e confere o uso na MESMA instrução do DELETE. Este
 * arquivo prova, com DELETE de verdade:
 *
 *   1. o caminho feliz (empresa, pessoa e contato do lote saem; o lote fica marcado; a vizinha
 *      não perde nada) e a prévia (`apagar = false`), que diz o mesmo e não apaga;
 *   2. a trava do lote: o segundo pedido devolve `ja_desfeito` e não apaga de novo;
 *   3. "teve uso": FK do núcleo (`lead_notes`, `vendas_registradas` com FK composta), uma tabela
 *      que o código NÃO conhece (completude por construção, lida do catálogo), `crm_lead_links`
 *      com `target_kind = 'contact'` (ponteiro sem FK), `import_rows` de OUTRO lote — e com os
 *      módulos instalados, `loyalty_ledger`;
 *   4. a CORRIDA: uma nota gravada (e ainda não confirmada) num contato do lote enquanto o
 *      desfazer roda. O desfazer espera a trava, a nota entra, e o contato fica;
 *   5. que só o `service_role` executa as duas funções (nem `anon`, nem `authenticated`: a org é
 *      parâmetro, e quem a decide é a rota, pela sessão).
 */
import { spawn } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { provisionadorasDoCatalogo } from "./molde-de-provisionadora";

const container = process.env.TEST_DB_CONTAINER as string;

const ORG = "66560000-0000-4000-8000-000000000001";
const VIZINHA = "66560000-0000-4000-8000-000000000002";
const ADMIN = "66560000-0000-4000-8000-0000000000aa";

interface Resposta {
  erro?: string;
  contatos: string[];
  pessoas: string[];
  empresas: string[];
  mantidos: Array<{ tipo: string; id: string; motivo: string }>;
}

function id(tag: string, n: string): string {
  return `66560000-${n}-4000-8000-0000000000${tag}`;
}
const contato = (tag: string) => id(tag, "3333");
const pessoa = (tag: string) => id(tag, "2222");
const empresa = (tag: string) => id(tag, "1111");
const lote = (tag: string) => id(tag, "4444");

function chamada(org: string, tag: string, apagar: boolean): string {
  return `select public.fn_importacao_desfazer('${org}', '${lote(tag)}', '${ADMIN}', ${apagar});`;
}

function desfazer(org: string, tag: string, apagar = true): Resposta {
  return JSON.parse(sql(chamada(org, tag, apagar))) as Resposta;
}

function existe(tabela: string, chave: string): boolean {
  return sql(`select count(*) from public.${tabela} where id = '${chave}';`) === "1";
}

/** Um lote terminado que criou empresa, pessoa (ligadas) e um contato ligado às duas. */
function semearLote(org: string, tag: string): void {
  sql(`
    insert into auth.users (id, email) values ('${ADMIN}', 'desfazer-6656@invariant.test') on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${org}', 'desfazer-${org.slice(-2)}', 'Desfazer', 'Desfazer') on conflict (id) do nothing;
    insert into public.import_batches (id, organization_id, kind, filename, status, created_by, completed_at)
      values ('${lote(tag)}', '${org}', 'companies_people', 'lote-${tag}.csv', 'completed', '${ADMIN}', now());
    insert into public.companies (id, organization_id, legal_name, created_by)
      values ('${empresa(tag)}', '${org}', 'Empresa ${tag}', '${ADMIN}');
    insert into public.people (id, organization_id, full_name, created_by)
      values ('${pessoa(tag)}', '${org}', 'Pessoa ${tag}', '${ADMIN}');
    insert into public.company_people (organization_id, company_id, person_id)
      values ('${org}', '${empresa(tag)}', '${pessoa(tag)}');
    insert into public.contacts (id, organization_id, display_name, email, person_id, company_id, source, source_metadata)
      values ('${contato(tag)}', '${org}', 'Contato ${tag}', 'contato-${tag}@invariant.test', '${pessoa(tag)}',
              '${empresa(tag)}', 'import_csv', jsonb_build_object('import_batch_id', '${lote(tag)}'));
    insert into public.import_rows (organization_id, batch_id, row_number, status, company_id, person_id, contact_id)
      values ('${org}', '${lote(tag)}', 1, 'success', '${empresa(tag)}', '${pessoa(tag)}', '${contato(tag)}');
  `);
}

/** O contato do lote ficou, com `tem_atividade`; a pessoa e a empresa ficam junto (ainda ligadas). */
function esperaQueOContatoFique(r: Resposta, tag: string): void {
  expect(r.erro).toBeUndefined();
  expect(r.contatos).toEqual([]);
  expect(r.mantidos).toContainEqual({ tipo: "contato", id: contato(tag), motivo: "tem_atividade" });
  expect(r.mantidos).toContainEqual({ tipo: "pessoa", id: pessoa(tag), motivo: "tem_contato" });
  expect(existe("contacts", contato(tag))).toBe(true);
  expect(existe("people", pessoa(tag))).toBe(true);
  expect(existe("companies", empresa(tag))).toBe(true);
}

function provarCaminhoFeliz(tag: string, tagVizinha: string): void {
  semearLote(ORG, tag);
  semearLote(VIZINHA, tagVizinha);
  const previa = desfazer(ORG, tag, false);
  expect(previa).toEqual({ contatos: [contato(tag)], pessoas: [pessoa(tag)], empresas: [empresa(tag)], mantidos: [] });
  expect(existe("contacts", contato(tag)), "a prévia não apaga").toBe(true);
  expect(sql(`select undone_at is null from public.import_batches where id = '${lote(tag)}';`), "a prévia não marca").toBe("t");

  const r = desfazer(ORG, tag);
  expect(r).toEqual({ contatos: [contato(tag)], pessoas: [pessoa(tag)], empresas: [empresa(tag)], mantidos: [] });
  expect(existe("contacts", contato(tag))).toBe(false);
  expect(existe("people", pessoa(tag))).toBe(false);
  expect(existe("companies", empresa(tag))).toBe(false);
  expect(sql(`select count(*) from public.company_people where company_id = '${empresa(tag)}';`)).toBe("0");
  expect(
    sql(`select (undone_at is not null)::text || '|' || undone_by from public.import_batches where id = '${lote(tag)}';`),
  ).toBe(`true|${ADMIN}`);
  // A linha do lote fica (SET NULL) e continua contando a história.
  expect(sql(`select count(*) from public.import_rows where batch_id = '${lote(tag)}' and contact_id is null;`)).toBe("1");
  // A vizinha, semeada igual, não perde nada.
  expect(existe("contacts", contato(tagVizinha))).toBe(true);
  expect(existe("people", pessoa(tagVizinha))).toBe(true);
  expect(existe("companies", empresa(tagVizinha))).toBe(true);
  expect(sql(`select undone_at is null from public.import_batches where id = '${lote(tagVizinha)}';`)).toBe("t");
}

/** Uma sessão psql própria, aberta: o texto vai entrando e o psql executa à medida que chega. */
function sessao() {
  const p = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"]);
  let out = "";
  let err = "";
  p.stdout.on("data", (d: Buffer) => (out += d.toString()));
  p.stderr.on("data", (d: Buffer) => (err += d.toString()));
  const fim = new Promise<{ code: number | null; out: string; err: string }>((resolve) =>
    p.on("close", (code) => resolve({ code, out: out.trim(), err })),
  );
  return { escreve: (s: string) => p.stdin.write(s), fecha: () => p.stdin.end(), fim };
}

async function esperar(condicao: () => boolean, ms: number): Promise<boolean> {
  const limite = Date.now() + ms;
  while (Date.now() < limite) {
    if (condicao()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

describe("desfazer importação: instalação nova, sem módulo nenhum", () => {
  it("só o service_role executa as duas funções", () => {
    for (const fn of ["fn_importacao_desfazer(uuid,uuid,uuid,boolean)", "fn_importacao_uso_por_fk(regclass,text,text[])"]) {
      expect(sql(`select has_function_privilege('anon', 'public.${fn}', 'EXECUTE');`), `anon ${fn}`).toBe("f");
      expect(sql(`select has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE');`), `authenticated ${fn}`).toBe("f");
      expect(sql(`select has_function_privilege('service_role', 'public.${fn}', 'EXECUTE');`), `service_role ${fn}`).toBe("t");
    }
  });

  it("tabelas de módulo não existem aqui, e a conferência de uso não as cita (lê só o que há no catálogo)", () => {
    expect(sql(`select to_regclass('public.sales') is null and to_regclass('public.loyalty_ledger') is null;`)).toBe("t");
    const uso = sql(`select public.fn_importacao_uso_por_fk('public.contacts'::regclass, 'c.id', '{}'::text[]);`);
    expect(uso).toContain("x.contact_id = c.id");
    expect(uso).toContain("lead_notes");
    expect(uso).toContain("import_rows x where x.contact_id = c.id and x.batch_id <> $1");
    expect(uso).not.toContain("loyalty_ledger");
  });

  it("caminho feliz com DELETE real: sai o que o lote criou; a prévia diz o mesmo e não apaga; a vizinha fica", () => {
    provarCaminhoFeliz("01", "02");
  });

  it("a trava do lote: o segundo pedido devolve ja_desfeito e não apaga de novo", () => {
    expect(desfazer(ORG, "01")).toEqual({ erro: "ja_desfeito" });
    expect(desfazer(ORG, "01", false)).toEqual({ erro: "ja_desfeito" });
    expect(desfazer(VIZINHA, "01")).toEqual({ erro: "nao_encontrado" });
  });

  it("nota do agente (lead_notes, FK inline sem public.) segura o contato", () => {
    semearLote(ORG, "05");
    sql(`insert into public.lead_notes (organization_id, contact_id, headline, body) values ('${ORG}', '${contato("05")}', 'h', 'b');`);
    esperaQueOContatoFique(desfazer(ORG, "05"), "05");
  });

  it("venda registrada (FK composta por organização) segura o contato", () => {
    semearLote(ORG, "06");
    sql(`insert into public.vendas_registradas (organization_id, contact_id, valor_cents, data) values ('${ORG}', '${contato("06")}', 100, current_date);`);
    esperaQueOContatoFique(desfazer(ORG, "06"), "06");
  });

  it("tabela que o código não conhece, com coluna de outro nome: entra pelo catálogo (completude por construção)", () => {
    semearLote(ORG, "07");
    sql(`
      create table public.sonda_6656_uso (id uuid primary key default gen_random_uuid(), quem uuid references public.contacts(id) on delete cascade);
      insert into public.sonda_6656_uso (quem) values ('${contato("07")}');
    `);
    try {
      esperaQueOContatoFique(desfazer(ORG, "07"), "07");
    } finally {
      sql(`drop table public.sonda_6656_uso;`);
    }
  });

  it("vínculo de negócio sem FK (crm_lead_links, target_kind = 'contact') segura o contato", () => {
    semearLote(ORG, "08");
    sql(`
      insert into public.crm_pipelines (id, organization_id, name, slug) values ('${id("08", "5555")}', '${ORG}', 'P', 'p-6656');
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values ('${id("08", "6666")}', '${ORG}', '${id("08", "5555")}', 'Novo', 'novo', 1000);
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title) values ('${id("08", "7777")}', '${ORG}', '${id("08", "5555")}', '${id("08", "6666")}', 'Negócio');
      insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
        values ('${ORG}', '${id("08", "7777")}', 'contact', '${contato("08")}', 'related');
    `);
    esperaQueOContatoFique(desfazer(ORG, "08"), "08");
  });

  it("import_rows de OUTRO lote segura o contato; as do próprio lote, não", () => {
    semearLote(ORG, "09");
    sql(`
      insert into public.import_batches (id, organization_id, filename, status, created_by, completed_at)
        values ('${id("09", "8888")}', '${ORG}', 'outro.csv', 'completed', '${ADMIN}', now());
      insert into public.import_rows (organization_id, batch_id, row_number, status, contact_id)
        values ('${ORG}', '${id("09", "8888")}', 1, 'success', '${contato("09")}');
    `);
    esperaQueOContatoFique(desfazer(ORG, "09"), "09");
  });

  it("CORRIDA: nota gravada num contato do lote enquanto o desfazer roda — o desfazer espera e o contato fica", async () => {
    semearLote(ORG, "10");
    const a = sessao();
    a.escreve(`begin;\ninsert into public.lead_notes (organization_id, contact_id, headline, body) values ('${ORG}', '${contato("10")}', 'corrida', 'corrida');\nselect 'A_PRONTA';\n`);
    // A nota existe na transação de A, ainda não confirmada.
    expect(await esperar(() => sql(`select count(*) from pg_stat_activity where state = 'idle in transaction' and query like '%A_PRONTA%';`) === "1", 10_000)).toBe(true);

    const b = sessao();
    b.escreve(chamada(ORG, "10", true) + "\n");
    b.fecha();
    // B está parado numa trava (a de A), não terminou.
    const bEsperando = await esperar(
      () => sql(`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query like '%fn_importacao_desfazer%';`) === "1",
      10_000,
    );
    expect(bEsperando, "o desfazer devia esperar a transação que grava a nota").toBe(true);

    a.escreve("commit;\n");
    a.fecha();
    const [ra, rb] = await Promise.all([a.fim, b.fim]);
    expect(ra.code, ra.err).toBe(0);
    expect(rb.code, rb.err).toBe(0);
    const r = JSON.parse(rb.out) as Resposta;
    esperaQueOContatoFique(r, "10");
    expect(sql(`select count(*) from public.lead_notes where contact_id = '${contato("10")}';`), "a nota sobreviveu").toBe("1");
  });
});

describe("desfazer importação: com todos os módulos do catálogo instalados", () => {
  beforeAll(() => {
    const provisionadoras = provisionadorasDoCatalogo();
    expect(provisionadoras.length).toBeGreaterThan(0);
    for (const p of provisionadoras) sql(`select public.${p.nome}();`);
  });

  it("a conferência de uso passa a ler as tabelas de módulo", () => {
    const uso = sql(`select public.fn_importacao_uso_por_fk('public.contacts'::regclass, 'c.id', '{}'::text[]);`);
    expect(uso).toContain("loyalty_ledger");
    expect(uso).toContain("sales");
  });

  it("caminho feliz com DELETE real também com os gatilhos de módulo em contacts", () => {
    provarCaminhoFeliz("03", "04");
  });

  it("pontos de fidelidade (loyalty_ledger, tabela de módulo) seguram o contato", () => {
    semearLote(ORG, "11");
    sql(`insert into public.loyalty_ledger (organization_id, contact_id, points, reason) values ('${ORG}', '${contato("11")}', 10, 'teste');`);
    esperaQueOContatoFique(desfazer(ORG, "11"), "11");
  });
});
