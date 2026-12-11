import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  SQL_DA_PORTA_DA_ESTADIA,
  SQL_DAS_RESERVAS_DO_CONTATO,
} from "@/lib/agent-engine/agent/estadia-do-contato";

/**
 * AS DUAS CONSULTAS DO BLOCO DA ESTADIA contra o Postgres com o baseline
 * (veredito da T8 do plano da hotelaria).
 *
 * `buildEstadiaBlock` roda em todo turno de toda instalação e engole qualquer
 * erro de SQL (`catch` → '' + aviso no log): uma coluna com nome errado ou um
 * `to_char` inválido deixaria a IA sem a estadia, calada, e nenhum teste de
 * unidade (banco falso) veria. Aqui as consultas EXPORTADAS — as mesmas strings
 * que o turno manda — rodam de verdade, com `$1`/`$2` trocados por literais.
 *
 * Roda como o dono do banco (o papel do pool do worker vem de DATABASE_URL).
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER required");
const migrationPath = `supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.endsWith("_9636_modulo_hotelaria.sql"))}`;
const migration = readFileSync(migrationPath, "utf8");

const a = "ae000000-0000-4000-8000-000000000001", b = "ae000000-0000-4000-8000-000000000002";
const propA = "ae000000-0000-4000-8000-000000000021", propB = "ae000000-0000-4000-8000-000000000022";
const contatoA = "ae000000-0000-4000-8000-000000000031", contatoB = "ae000000-0000-4000-8000-000000000032";
const token = (c: string) => c.repeat(40);

/** Só a saída da ÚLTIMA consulta conta: o resto (provisionadora, seeds) vai para /dev/null. */
function psql(preparo: string, consulta: string): string[] {
  const body = `\\o /dev/null\n${preparo}\n\\o\n${consulta}`;
  return execFileSync("docker", ["exec", "-i", container!, "psql", "-U", "postgres", "-d", "postgres", "-qtA", "-F", "|", "-v", "ON_ERROR_STOP=1", "-f", "-"], {
    encoding: "utf8", input: `begin;\n${migration}\n${body}\nrollback;`, stdio: ["pipe", "pipe", "pipe"],
  }).trim().split("\n").filter(Boolean);
}

/** `$n` → literal, do maior para o menor (`$10` antes de `$1`). */
function comParametros(consulta: string, valores: string[]): string {
  return valores.reduceRight((q, v, i) => q.replaceAll(`$${i + 1}`, `'${v}'`), consulta);
}

const porta = (org: string) => `${comParametros(SQL_DA_PORTA_DA_ESTADIA, [org])};`;
const reservas = (org: string, contato: string) => `${comParametros(SQL_DAS_RESERVAS_DO_CONTATO, [org, contato])};`;

const organizacoes = (ativaA: string) => `
insert into public.organizations(id,slug,legal_name,display_name,settings)
  values ('${a}','estadia-probe-a','A','A','{"hotelaria":{"ativa":${ativaA}}}'::jsonb),
         ('${b}','estadia-probe-b','B','B','{"hotelaria":{"ativa":true}}'::jsonb);`;

const instalado = (estado = "ativo") => `
select public.fn_hotelaria_provisionar();
insert into public.modulos_instalados(modulo,estado) values ('hotelaria','${estado}') on conflict (modulo) do update set estado='${estado}';`;

const dados = `
insert into public.hotelaria_propriedades(id,organization_id,nome,path_token,segredo_cifrado,fuso)
  values ('${propA}','${a}','Pousada Serra','${token("e")}','segredo-ficticio-a','America/Manaus'),
         ('${propB}','${b}','Hotel B','${token("f")}','segredo-ficticio-b','America/Sao_Paulo');
insert into public.contacts(id,organization_id,name) values ('${contatoA}','${a}','Hóspede A'),('${contatoB}','${b}','Hóspede B');
insert into public.hotelaria_reservas(organization_id,propriedade_id,external_id,contact_id,status,chegada,saida,quarto,checkout_em)
  values ('${a}','${propA}','E-1','${contatoA}','hospedada','2026-12-20','2026-12-23','214',null),
         ('${a}','${propA}','E-2','${contatoA}','finalizada','2026-11-02','2026-11-04',null,'2026-11-04 14:05:09+00'),
         ('${a}','${propA}','E-3','${contatoA}','cancelada','2027-01-10','2027-01-12',null,null),
         ('${b}','${propB}','E-9','${contatoB}','hospedada','2026-12-20','2026-12-23','1',null);`;

describe("Hotelaria — as consultas da estadia no turno, contra o banco real", () => {
  it("instalação sem o módulo: a porta roda e diz não instalada (sem tocar tabela que não existe)", () => {
    expect(psql(`${organizacoes("true")}`, porta(a))).toEqual(["f|t"]);
  });

  it("módulo ativo + empresa ligada → t|t", () => {
    expect(psql(`${instalado()}\n${organizacoes("true")}`, porta(a))).toEqual(["t|t"]);
  });

  it("módulo suspenso → não instalada, mesmo com as tabelas", () => {
    expect(psql(`${instalado("suspenso")}\n${organizacoes("true")}`, porta(a))).toEqual(["f|t"]);
  });

  it("\"true\" em texto não liga a empresa; sem a chave, também não", () => {
    expect(psql(`${instalado()}\n${organizacoes('"true"')}`, porta(a))).toEqual(["t|f"]);
    expect(
      psql(`${instalado()}\ninsert into public.organizations(id,slug,legal_name,display_name) values ('${a}','estadia-probe-a','A','A');`, porta(a)),
    ).toEqual(["t|f"]);
  });

  it("as reservas do contato: só da organização e do contato, sem a cancelada, datas no formato que o turno lê", () => {
    const linhas = psql(`${instalado()}\n${organizacoes("true")}\n${dados}`, reservas(a, contatoA));
    expect(linhas).toHaveLength(2);
    const [hospedada, finalizada] = linhas.map((l) => l.split("|"));
    // id|propriedade_id|contact_id|status|chegada|saida|quarto|checkout_em|hotel|fuso
    expect(hospedada!.slice(1)).toEqual([propA, contatoA, "hospedada", "2026-12-20", "2026-12-23", "214", "", "Pousada Serra", "America/Manaus"]);
    expect(finalizada!.slice(1)).toEqual([propA, contatoA, "finalizada", "2026-11-02", "2026-11-04", "", "2026-11-04T14:05:09Z", "Pousada Serra", "America/Manaus"]);
  });

  it("o contato de B pedido com a organização A não devolve nada (o filtro de organização vale)", () => {
    expect(psql(`${instalado()}\n${organizacoes("true")}\n${dados}`, reservas(a, contatoB))).toEqual([]);
    // Controle positivo: o mesmo contato pela própria organização devolve a reserva.
    expect(psql(`${instalado()}\n${organizacoes("true")}\n${dados}`, reservas(b, contatoB))).toHaveLength(1);
  });
});
