/**
 * DESFAZER UMA IMPORTAÇÃO (A24, #6656) CONTRA O POSTGRES DO BASELINE.
 *
 * Duas coisas que o teste unitário não alcança, porque o banco dele é uma memória:
 *
 *   1. A lista de "teve uso" (`TABELAS_COM_ATIVIDADE_DO_CONTATO`) contra o CATÁLOGO real: toda FK
 *      para `contacts` em `pg_constraint` está na lista ou em `FKS_DO_CONTATO_TRATADAS_A_PARTE`.
 *      Medido duas vezes: na instalação nova (módulo nenhum) e com TODA `fn_*_provisionar()`
 *      chamada, que é onde nascem `sales`, `loyalty_ledger`, `hotelaria_reservas`…
 *   2. Os DELETE reais, na ordem e com os filtros de `desfazerImportacao` (contatos, pessoas,
 *      empresas, sempre com `organization_id`, e a marca no lote), com os gatilhos e as FKs de
 *      verdade — de novo nos dois estados, porque módulo instalado acrescenta gatilho de DELETE
 *      em `contacts`. A organização vizinha é o controle: não perde uma linha.
 *
 * E a premissa do conserto do 42P01: numa instalação nova, as tabelas de módulo da lista NÃO
 * existem (`to_regclass` nulo). Se um dia passarem a existir sempre, o teste avisa, e o
 * tratamento de tabela ausente em `idsComLinha` vira só defesa.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { FKS_DO_CONTATO_TRATADAS_A_PARTE, TABELAS_COM_ATIVIDADE_DO_CONTATO } from "@/lib/crm-b2b/import-undo";

import { sql } from "./gov-helpers";
import { provisionadorasDoCatalogo } from "./molde-de-provisionadora";

const ORG = "66560000-0000-4000-8000-000000000001";
const VIZINHA = "66560000-0000-4000-8000-000000000002";
const ADMIN = "66560000-0000-4000-8000-0000000000aa";

const LISTA = new Set<string>(TABELAS_COM_ATIVIDADE_DO_CONTATO);

function linhas(consulta: string): string[] {
  return sql(consulta)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/** `tabela.coluna` de toda FK de `public` para `public.contacts`, como o catálogo a guarda. */
function fksDoCatalogo(): string[] {
  return linhas(`
    select distinct cl.relname || '.' || a.attname
      from pg_constraint c
      join pg_class cl on cl.oid = c.conrelid
      join pg_namespace n on n.oid = cl.relnamespace and n.nspname = 'public'
      join lateral unnest(c.conkey) as k(attnum) on true
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
     where c.contype = 'f'
       and c.confrelid = 'public.contacts'::regclass
       and a.attname <> 'organization_id'
     order by 1;
  `);
}

function foraDaLista(pares: string[]): string[] {
  return pares.filter((par) => {
    if (par in FKS_DO_CONTATO_TRATADAS_A_PARTE) return false;
    const [tabela, coluna] = par.split(".");
    return !(coluna === "contact_id" && LISTA.has(tabela ?? ""));
  });
}

function id(tag: string, n: string): string {
  return `66560000-${n}-4000-8000-0000000000${tag}`;
}

/** Um lote terminado que criou empresa, pessoa (ligadas) e um contato ligado às duas. */
function semearLote(org: string, tag: string): void {
  sql(`
    insert into auth.users (id, email) values ('${ADMIN}', 'desfazer-6656@invariant.test') on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${org}', 'desfazer-${org.slice(-2)}', 'Desfazer ${tag}', 'Desfazer ${tag}') on conflict (id) do nothing;
    insert into public.import_batches (id, organization_id, kind, filename, status, created_by, completed_at)
      values ('${id(tag, "4444")}', '${org}', 'companies_people', 'lote-${tag}.csv', 'completed', '${ADMIN}', now());
    insert into public.companies (id, organization_id, legal_name, created_by)
      values ('${id(tag, "1111")}', '${org}', 'Empresa ${tag}', '${ADMIN}');
    insert into public.people (id, organization_id, full_name, created_by)
      values ('${id(tag, "2222")}', '${org}', 'Pessoa ${tag}', '${ADMIN}');
    insert into public.company_people (organization_id, company_id, person_id)
      values ('${org}', '${id(tag, "1111")}', '${id(tag, "2222")}');
    insert into public.contacts (id, organization_id, display_name, email, person_id, company_id, source, source_metadata)
      values ('${id(tag, "3333")}', '${org}', 'Contato ${tag}', 'contato-${tag}@invariant.test', '${id(tag, "2222")}',
              '${id(tag, "1111")}', 'import_csv', jsonb_build_object('import_batch_id', '${id(tag, "4444")}'));
    insert into public.import_rows (organization_id, batch_id, row_number, status, company_id, person_id, contact_id)
      values ('${org}', '${id(tag, "4444")}', 1, 'success', '${id(tag, "1111")}', '${id(tag, "2222")}', '${id(tag, "3333")}');
  `);
}

/** A sequência de `desfazerImportacao`, com os mesmos filtros. ON_ERROR_STOP=1: qualquer recusa reprova. */
function desfazer(org: string, tag: string): void {
  sql(`
    delete from public.contacts where organization_id = '${org}' and id in ('${id(tag, "3333")}');
    delete from public.people where organization_id = '${org}' and id in ('${id(tag, "2222")}');
    delete from public.companies where organization_id = '${org}' and id in ('${id(tag, "1111")}');
    update public.import_batches set undone_at = now(), undone_by = '${ADMIN}'
     where organization_id = '${org}' and id = '${id(tag, "4444")}';
  `);
}

function provarDesfazer(tag: string, tagVizinha: string): void {
  semearLote(ORG, tag);
  semearLote(VIZINHA, tagVizinha);
  expect(sql(`select count(*) from public.contacts where id = '${id(tag, "3333")}';`), "controle: semeado").toBe("1");
  desfazer(ORG, tag);
  expect(sql(`select count(*) from public.contacts where id = '${id(tag, "3333")}';`)).toBe("0");
  expect(sql(`select count(*) from public.people where id = '${id(tag, "2222")}';`)).toBe("0");
  expect(sql(`select count(*) from public.companies where id = '${id(tag, "1111")}';`)).toBe("0");
  expect(sql(`select count(*) from public.company_people where company_id = '${id(tag, "1111")}';`)).toBe("0");
  // O lote fica, marcado; a linha dele perde os ponteiros (SET NULL) e continua contando a história.
  expect(
    sql(`select (undone_at is not null)::text || '|' || undone_by from public.import_batches where id = '${id(tag, "4444")}';`),
  ).toBe(`true|${ADMIN}`);
  expect(
    sql(`select count(*) from public.import_rows where batch_id = '${id(tag, "4444")}' and contact_id is null and person_id is null and company_id is null;`),
  ).toBe("1");
  // A vizinha, semeada igual, não perde nada.
  expect(sql(`select count(*) from public.contacts where id = '${id(tagVizinha, "3333")}';`)).toBe("1");
  expect(sql(`select count(*) from public.people where id = '${id(tagVizinha, "2222")}';`)).toBe("1");
  expect(sql(`select count(*) from public.companies where id = '${id(tagVizinha, "1111")}';`)).toBe("1");
  expect(sql(`select undone_at is null from public.import_batches where id = '${id(tagVizinha, "4444")}';`)).toBe("t");
}

describe("desfazer importação: instalação nova, sem módulo nenhum", () => {
  it("as tabelas de módulo da lista não existem (premissa do 42P01/PGRST205)", () => {
    for (const t of ["sales", "calendar_waitlist", "email_cadence_enrollments", "ouvidoria_manifestacoes"]) {
      expect(LISTA.has(t), t).toBe(true);
      expect(sql(`select to_regclass('public.${t}') is null;`), `${t} existe sem o módulo`).toBe("t");
    }
  });

  it("o catálogo tem FKs para contacts (controle de vacuidade) e todas estão na lista ou tratadas à parte", () => {
    const fks = fksDoCatalogo();
    expect(fks.length).toBeGreaterThanOrEqual(40);
    expect(fks).toContain("orders.contact_id");
    expect(fks).toContain("lead_notes.contact_id");
    expect(foraDaLista(fks)).toEqual([]);
  });

  it("os DELETE reais passam (gatilhos e FKs de verdade) e só tocam a organização", () => {
    provarDesfazer("01", "02");
  });
});

describe("desfazer importação: com todos os módulos do catálogo instalados", () => {
  beforeAll(() => {
    const provisionadoras = provisionadorasDoCatalogo();
    expect(provisionadoras.length).toBeGreaterThan(0);
    for (const p of provisionadoras) sql(`select public.${p.nome}();`);
  });

  it("o catálogo com módulos: toda FK para contacts está na lista ou tratada à parte", () => {
    const fks = fksDoCatalogo();
    // Controle: as tabelas de módulo nasceram e entraram na conta.
    expect(fks).toContain("sales.contact_id");
    expect(fks).toContain("loyalty_ledger.contact_id");
    expect(foraDaLista(fks)).toEqual([]);
  });

  it("nenhum nome da lista é fantasma: com os módulos, cada tabela tem contact_id com FK para contacts", () => {
    const fks = new Set(fksDoCatalogo());
    expect(TABELAS_COM_ATIVIDADE_DO_CONTATO.filter((t) => !fks.has(`${t}.contact_id`))).toEqual([]);
  });

  it("os DELETE reais passam também com os gatilhos de módulo em contacts", () => {
    provarDesfazer("03", "04");
  });
});
