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
  "trabalhadores_equipe_revisoes",
  "trabalhadores_contas",
  "trabalhadores_executores",
  "trabalhadores_disparos",
  "trabalhadores_vinculos",
  "trabalhadores_dependencias",
  "trabalhadores_comentarios",
  "trabalhadores_eventos",
  "trabalhadores_selecao",
  "trabalhadores_marcos",
  "trabalhadores_entregas",
  "trabalhadores_propostas",
  "trabalhadores_itens",
  "trabalhadores_decisoes",
  "trabalhadores_ensaios",
  "trabalhadores_ensaio_casos",
  "trabalhadores_avaliacoes",
  "trabalhadores_avaliacao_alvos",
  "trabalhadores_metricas",
  "trabalhadores_negocios_anteriores",
];

moldeDeProvisionadora({ modulo: "trabalhadores", tabelas: TABELAS, protecaoPropria: TABELAS });

const arquivo = readdirSync("supabase/migrations").find((f) => f.endsWith("_trabalhadores_espera_e_analise_completa.sql"));
const migration = () => readFileSync(`supabase/migrations/${arquivo}`, "utf8");

// As funções já são comparadas por `apendice-do-baseline-nao-diverge-da-cadeia`; o fecho, só aqui.
it("o baseline leva o fecho que completa as tabelas de quem já instalou", () => {
  const fecho = /do \$reaplicar\$[\s\S]*?end \$reaplicar\$;/.exec(migration())?.[0];
  expect(fecho).toContain("perform public.fn_trabalhadores_provisionar();");
  expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(fecho);
});

it("com o módulo instalado, aplicar a migration de novo completa as tabelas", () => {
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
  expect(saida.split("\n").filter((l) => /^\d+$/.test(l))).toEqual(["28", "29", "29"]);
});

it("no baseline a provisionadora e o fecho aparecem uma vez só, e o fecho vem depois de toda função do módulo", () => {
  const baseline = readFileSync("supabase/baseline.sql", "utf8");
  const vezes = (trecho: string) => baseline.split(trecho).length - 1;
  expect(vezes("create or replace function public.fn_trabalhadores_provisionar()")).toBe(1);
  expect(vezes("perform public.fn_trabalhadores_provisionar();")).toBe(1);
  const fecho = baseline.indexOf("perform public.fn_trabalhadores_provisionar();");
  expect(baseline.slice(fecho)).not.toMatch(/create or replace function public\.fn_\w*trabalhadores/);
});
