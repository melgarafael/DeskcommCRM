import { readFileSync, readdirSync } from "node:fs";

import { expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { moldeDeProvisionadora } from "./molde-de-provisionadora";

const TABELAS = [
  "trabalhadores_equipe",
  "trabalhadores_rotinas",
  "trabalhadores_tarefas",
  "trabalhadores_execucoes",
  "trabalhadores_leituras",
  "trabalhadores_relatorios",
  "trabalhadores_achados",
  "trabalhadores_provas",
  "trabalhadores_correcoes",
];

moldeDeProvisionadora({ modulo: "trabalhadores", tabelas: TABELAS, protecaoPropria: TABELAS });

const arquivo = readdirSync("supabase/migrations").find((f) => f.endsWith("_trabalhadores_base.sql"));
const migration = () => readFileSync(`supabase/migrations/${arquivo}`, "utf8");

it("o baseline leva o mesmo SQL da migration, inclusive o fecho de quem já instalou", () => {
  expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(migration());
});

it("com o módulo instalado, aplicar a migration de novo completa as nove tabelas", () => {
  const contar = `select count(*) from pg_tables
    where schemaname = 'public' and tablename in (${TABELAS.map((t) => `'${t}'`).join(", ")});`;
  // A tabela tirada antes prova que o fecho chamou a provisionadora.
  const saida = sql(`
    begin;
    select public.fn_trabalhadores_provisionar();
    insert into public.modulos_instalados (modulo) values ('trabalhadores');
    drop table public.trabalhadores_correcoes;
    ${contar}
    ${migration()}
    ${contar}
    ${migration()}
    ${contar}
    rollback;
  `);
  expect(saida.split("\n").filter((l) => /^\d+$/.test(l))).toEqual(["8", "9", "9"]);
});
