/**
 * O destino padrão de `fn_google_catalog` (#6248), medido no banco e não no texto.
 *
 * A cerca de tests/unit/agenda-google-destino-apos-reconectar.test.ts lê o SQL.
 * Aqui a função roda: reconectar a mesma conta e trocar de conta com a antiga
 * desconectada têm de devolver o destino; e a escolha feita numa conta que está
 * só em recuo passageiro (`rate_limited`) não pode ser trocada pelo catálogo da
 * outra conta.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { GOV_AGENT_A, GOV_ORG, seedGov } from "./gov-helpers";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
beforeAll(() => seedGov());
afterAll(() => pool.end());
beforeEach(async () => {
  await pool.query("delete from calendar_connections where organization_id=$1 and user_id=$2", [GOV_ORG, GOV_AGENT_A]);
});

const agenda = (id: string, primary = false, accessRole = "owner") => ({ id, summary: id, primary, accessRole });

async function conexao(status = "healthy"): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "insert into calendar_connections(id,organization_id,user_id,provider,account_email,status) values($1,$2,$3,'google_calendar',$4,$5)",
    [id, GOV_ORG, GOV_AGENT_A, `${id}@test.example`, status],
  );
  return id;
}

async function catalogo(conn: string, itens: ReturnType<typeof agenda>[]) {
  const { rows } = await pool.query("select calendar_selection_revision::text r from calendar_connections where id=$1", [conn]);
  await pool.query("select fn_google_catalog($1,$2,$3::jsonb,$4)", [GOV_ORG, conn, JSON.stringify(itens), rows[0].r]);
}

async function destinos(): Promise<string[]> {
  const { rows } = await pool.query(
    `select k.connection_id||'/'||k.external_calendar_id d from calendar_connection_calendars k
       join calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
      where k.organization_id=$1 and c.user_id=$2 and k.is_destination order by 1`,
    [GOV_ORG, GOV_AGENT_A],
  );
  return rows.map((r: { d: string }) => r.d);
}

/** O que app/api/v1/agenda/google/desconectar/route.ts faz no banco. */
async function desconectar(conn: string) {
  await pool.query("delete from calendar_connection_calendars where connection_id=$1", [conn]);
  await pool.query("update calendar_connections set status='disconnected' where id=$1", [conn]);
}

it("controle: a primeira conexão marca a primária como destino", async () => {
  const a = await conexao();
  await catalogo(a, [agenda("pessoal", true), agenda("time", false, "writer")]);
  expect(await destinos()).toEqual([`${a}/pessoal`]);
});

it("reconectar a mesma conta devolve o destino à primária", async () => {
  const a = await conexao();
  await catalogo(a, [agenda("pessoal", true)]);
  await desconectar(a);
  // O callback reaproveita a linha pelo upsert, com a revisão que ela já tinha.
  await pool.query("update calendar_connections set status='healthy' where id=$1", [a]);
  await catalogo(a, [agenda("pessoal", true)]);
  expect(await destinos()).toEqual([`${a}/pessoal`]);
});

it("conectar outra conta com a antiga desconectada marca a primária da nova", async () => {
  const antiga = await conexao();
  await catalogo(antiga, [agenda("pessoal", true)]);
  await desconectar(antiga);
  const nova = await conexao();
  await catalogo(nova, [agenda("outra", true)]);
  expect(await destinos()).toEqual([`${nova}/outra`]);
});

it("destino vivo em outra conta é preservado", async () => {
  const a = await conexao();
  const b = await conexao();
  await catalogo(a, [agenda("pessoal-a", true)]);
  await catalogo(b, [agenda("pessoal-b", true), agenda("trabalho", false, "writer")]);
  await pool.query("update calendar_connection_calendars set is_destination=(connection_id=$2 and external_calendar_id='trabalho') where connection_id in ($1,$2)", [a, b]);
  await catalogo(a, [agenda("pessoal-a", true)]);
  expect(await destinos()).toEqual([`${b}/trabalho`]);
});

it("a escolha numa conta em recuo passageiro não é trocada pelo catálogo da outra", async () => {
  const a = await conexao();
  const b = await conexao();
  await catalogo(a, [agenda("pessoal-a", true)]);
  await catalogo(b, [agenda("pessoal-b", true), agenda("trabalho", false, "writer")]);
  await pool.query("update calendar_connection_calendars set is_destination=(connection_id=$2 and external_calendar_id='trabalho') where connection_id in ($1,$2)", [a, b]);
  // 429 do Google: a conexão B fica `rate_limited` por minutos e volta sozinha.
  await pool.query("update calendar_connections set status='rate_limited' where id=$1", [b]);
  await catalogo(a, [agenda("pessoal-a", true)]);
  expect(await destinos()).toEqual([`${b}/trabalho`]);
});
