import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, expect, it } from "vitest";

import { IDIOMAS_VISIVEIS } from "@/lib/i18n/registro";

/**
 * Os três tipos de agendamento que toda empresa ganha ao nascer saem no idioma
 * dela, e acompanham a troca de idioma ENQUANTO ninguém os renomeou. A empresa
 * criada pelo painel nasce em pt-BR e só depois recebe o idioma: sem a segunda
 * metade, ela ficaria com os nomes em português para sempre.
 */

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
afterAll(() => pool.end());

async function nova(locale?: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name, locale)
     values ($1, $2, 'T', 'T', coalesce($3, 'pt-BR'))`,
    [id, `tipos-${id.slice(0, 8)}`, locale ?? null],
  );
  return id;
}

async function nomes(org: string): Promise<Record<string, string>> {
  const { rows } = await pool.query<{ slug: string; name: string }>(
    "select slug, name from calendar_event_types where organization_id = $1",
    [org],
  );
  return Object.fromEntries(rows.map((r) => [r.slug, r.name]));
}

const trocar = (org: string, locale: string) =>
  pool.query("update organizations set locale = $2 where id = $1", [org, locale]);

const PT = { consulta: "Consulta", reuniao: "Reunião", atendimento: "Atendimento" };
const UK = { consulta: "Консультація", reuniao: "Зустріч", atendimento: "Прийом" };

it("empresa em ucraniano nasce com os tipos em ucraniano", async () => {
  expect(await nomes(await nova("uk"))).toEqual(UK);
});

it("português continua como era, e idioma sem tradução cai nele", async () => {
  for (const locale of ["pt-BR", "pt-PT", "xx"]) expect(await nomes(await nova(locale))).toEqual(PT);
});

it("todo idioma servido pela interface tem os três nomes próprios", async () => {
  for (const { codigo } of IDIOMAS_VISIVEIS) {
    if (codigo.startsWith("pt")) continue;
    const n = await nomes(await nova(codigo));
    expect(Object.keys(n).sort(), codigo).toEqual(["atendimento", "consulta", "reuniao"]);
    expect(n.reuniao, codigo).not.toBe(PT.reuniao);
    expect(n.atendimento, codigo).not.toBe(PT.atendimento);
  }
});

it("empresa que nasce sem idioma recebe os nomes quando o idioma chega", async () => {
  const org = await nova();
  await trocar(org, "uk");
  expect(await nomes(org)).toEqual(UK);
  await trocar(org, "en");
  expect((await nomes(org)).reuniao).toBe("Meeting");
});

it("o nome que alguém escreveu não muda, e as outras empresas também não", async () => {
  const org = await nova();
  const vizinha = await nova();
  await pool.query(
    "update calendar_event_types set name = 'Vistoria' where organization_id = $1 and slug = 'consulta'",
    [org],
  );
  await trocar(org, "uk");
  expect(await nomes(org)).toEqual({ ...UK, consulta: "Vistoria" });
  expect(await nomes(vizinha)).toEqual(PT);
});

it("as funções novas não ficam expostas", async () => {
  const { rows } = await pool.query(
    `select proname, has_function_privilege('anon', oid, 'execute') as anon,
            has_function_privilege('authenticated', oid, 'execute') as auth
       from pg_proc where proname in ('fn_nome_do_tipo_semeado', 'fn_traduzir_tipos_semeados') order by 1`,
  );
  expect(rows).toEqual([
    { proname: "fn_nome_do_tipo_semeado", anon: false, auth: false },
    { proname: "fn_traduzir_tipos_semeados", anon: false, auth: false },
  ]);
});
