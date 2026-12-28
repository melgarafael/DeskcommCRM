import { readFileSync, readdirSync } from "node:fs";

import { expect, it } from "vitest";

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

it("o baseline leva o mesmo SQL da migration, inclusive o fecho de quem já instalou", () => {
  const arquivo = readdirSync("supabase/migrations").find((f) => f.endsWith("_trabalhadores_base.sql"));
  const migration = readFileSync(`supabase/migrations/${arquivo}`, "utf8");
  expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(migration);
});
