/**
 * TETO DE VAGAS POR DIA DO SERVIÇO — a cota do convênio (#5369).
 *
 * O teto é uma coluna nullable de `calendar_event_types` (NULL = sem teto) e a
 * conta mora dentro de `fn_calendar_service_check`: a prévia e a gravação
 * (`fn_calendar_service_book`, sob `fn_calendar_service_lock`) passam pela mesma
 * função, então tela, agente e API leem a mesma cota e a corrida fica sob a
 * trava da organização.
 *
 * O que esta cerca prova, no PostgreSQL de verdade (nunca em dublê):
 *
 *   (a) `fn_calendar_service_configure` grava o teto e a ordem de preferência
 *       (`position`), e `fn_calendar_service_read` devolve os dois — a migration
 *       redefiniu as duas funções a partir da versão da 9706 e não pode perder
 *       nem o teto nem a ordem;
 *   (b) no modo INDIVIDUAL, depois de o dia bater o teto, a prévia corta a
 *       oferta com `reason = 'teto_de_vagas_por_dia'` e a gravação recusa;
 *   (c) duas reservas concorrentes no mesmo dia com uma vaga de cota restante:
 *       só uma passa, a outra é recusada pelo teto;
 *   (d) o dia é o dia LOCAL do serviço (o teto de uma terça não conta quarta);
 *   (e) sem teto (NULL), nada muda — o controle de sempre.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const diaBase = new Date();
diaBase.setUTCHours(0, 0, 0, 0);
diaBase.setUTCDate(diaBase.getUTCDate() + ((2 - diaBase.getUTCDay() + 7) % 7 || 7));
function em(hora: string, dias = 0): string {
  const alvo = new Date(diaBase);
  alvo.setUTCDate(alvo.getUTCDate() + dias);
  return `${alvo.toISOString().slice(0, 10)}T${hora}`;
}
// 17:00Z = 14:00 em America/Sao_Paulo; a programação da fixture é 840 (14:00 local).
const semana = (n: number, hora = "17:00:00Z") => em(hora, 7 * n);
const agora = new Date().toISOString();

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres` });
const tenant = () => ({ org: randomUUID(), manager: randomUUID() });
const tenantA = tenant();
const OUTRO_PROFISSIONAL = "50000000-0000-4000-8000-000000000005";

beforeAll(async () => {
  await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Clínica fictícia','Clínica fictícia')", [tenantA.org]);
  for (const pessoa of [tenantA.manager, OUTRO_PROFISSIONAL]) {
    await pool.query("insert into auth.users(id,email) values($1,$2)", [pessoa, `${pessoa}@example.test`]);
    await pool.query("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,$3,now())", [tenantA.org, pessoa, pessoa === tenantA.manager ? "manager" : "agent"]);
    await pool.query(`insert into attendant_availability(organization_id,user_id,is_available,capacity,schedule)
      values($1,$2,true,5,$3::jsonb)`, [tenantA.org, pessoa, JSON.stringify({ timezone: "America/Sao_Paulo", windows: [{ dow: 2, start: "08:00", end: "18:00" }] })]);
  }
});
afterAll(() => pool.end());

/** Serviço individual com horários fixos às 14h, 15h, 16h e 17h locais da próxima terça. */
async function servico(teto: number | null): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into calendar_event_types(id,organization_id,name,slug,duration_minutes,minimum_notice_minutes,service_enabled,booking_mode,service_timezone,teto_de_vagas_por_dia) values($1::uuid,$2,'Procedimento fictício',$1::text,30,0,true,'individual','America/Sao_Paulo',$3)", [id, tenantA.org, teto]);
  for (const minuto of [840, 900, 960, 1020]) {
    await pool.query("insert into calendar_service_schedule(organization_id,event_type_id,weekday,timing_kind,start_minute) values($1,$2,2,'fixed',$3)", [tenantA.org, id, minuto]);
  }
  await pool.query("insert into calendar_service_professionals(organization_id,event_type_id,user_id,position) values($1,$2,$3,0)", [tenantA.org, id, tenantA.manager]);
  return id;
}
async function contato(): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'Pessoa fictícia')", [id, tenantA.org]);
  return id;
}
async function reservar(tipo: string, quando: string) {
  const { rows } = await pool.query("select fn_calendar_service_book($1,$2,$3::jsonb) r", [tenantA.org,
    { type: "user", id: tenantA.manager }, JSON.stringify({ event_type_id: tipo, starts_at: quando, contact_id: await contato(), operation_key: randomUUID() })]);
  return rows[0].r;
}
async function conferir(tipo: string, quando: string) {
  const { rows } = await pool.query("select fn_calendar_service_check($1,$2,$3,null,null,$4) r", [tenantA.org, tipo, quando, agora]);
  return rows[0].r as { available: boolean; reason: string | null; occupied?: number };
}
async function previa(tipo: string, quando: string[]) {
  const { rows } = await pool.query("select fn_calendar_service_preview($1,$2,$3::jsonb,null,$4) r", [tenantA.org, tipo, JSON.stringify(quando), agora]);
  return rows[0].r as Array<{ available: boolean; reason: string | null; starts_at: string }>;
}

describe("teto de vagas por dia do serviço", () => {
  it("configure grava o teto e a ordem, e read devolve os dois", async () => {
    const tipo = randomUUID();
    await pool.query("insert into calendar_event_types(id,organization_id,name,slug,duration_minutes,minimum_notice_minutes,service_enabled,booking_mode,service_timezone) values($1::uuid,$2,'Procedimento fictício',$1::text,30,0,true,'individual','America/Sao_Paulo')", [tipo, tenantA.org]);
    const { rows: [atual] } = await pool.query("select service_revision from calendar_event_types where organization_id=$1 and id=$2", [tenantA.org, tipo]);
    const config = {
      event_type_id: tipo, expected_revision: atual.service_revision, service_enabled: true, booking_mode: "individual",
      service_capacity: null, teto_de_vagas_por_dia: 3, service_timezone: "America/Sao_Paulo",
      service_publication_mode: "none", professionals: [OUTRO_PROFISSIONAL, tenantA.manager],
      resources: [], calendar_sources: [],
      schedule: [{ weekday: 2, timing_kind: "fixed", start_minute: 840, end_minute: null, duration_minutes: null, capacity_rule: "inherit", capacity_limit: null }],
    };
    const { rows } = await pool.query("select fn_calendar_service_configure($1,$2::jsonb,$3::jsonb) r", [tenantA.org,
      { type: "user", id: tenantA.manager }, JSON.stringify(config)]);
    expect(rows[0].r).toMatchObject({ teto_de_vagas_por_dia: 3, professionals: [OUTRO_PROFISSIONAL, tenantA.manager] });
    const lido = await pool.query("select fn_calendar_service_read($1,$2) r", [tenantA.org, tipo]);
    expect(lido.rows[0].r).toMatchObject({ teto_de_vagas_por_dia: 3, professionals: [OUTRO_PROFISSIONAL, tenantA.manager] });

    // FORA de 1..100000 não grava.
    const revision = Number(rows[0].r.service_revision);
    await expect(pool.query("select fn_calendar_service_configure($1,$2::jsonb,$3::jsonb) r", [tenantA.org,
      { type: "user", id: tenantA.manager }, JSON.stringify({ ...config, expected_revision: revision, teto_de_vagas_por_dia: 0 })])).rejects.toThrow(/service_teto_invalid/);
  });

  it("no modo individual, o teto corta a prévia e recusa a gravação depois de N reservas reais", async () => {
    const tipo = await servico(2);
    // Controle: antes de qualquer reserva, as quatro vagas do dia são oferecidas.
    expect((await previa(tipo, [semana(0, "17:00:00Z"), semana(0, "18:00:00Z"), semana(0, "19:00:00Z"), semana(0, "20:00:00Z")])).map((l) => l.available))
      .toEqual([true, true, true, true]);

    // Duas reservas reais pelo produto (o mesmo caminho da tela/agente).
    await reservar(tipo, semana(0, "17:00:00Z"));
    await reservar(tipo, semana(0, "18:00:00Z"));

    // A terceira vaga do dia já não é oferecida e a gravação recusa pelo teto.
    expect(await conferir(tipo, semana(0, "19:00:00Z"))).toMatchObject({ available: false, reason: "teto_de_vagas_por_dia" });
    expect((await previa(tipo, [semana(0, "19:00:00Z"), semana(0, "20:00:00Z")])).map((l) => [l.available, l.reason]))
      .toEqual([[false, "teto_de_vagas_por_dia"], [false, "teto_de_vagas_por_dia"]]);
    await expect(reservar(tipo, semana(0, "19:00:00Z"))).rejects.toThrow(/teto_de_vagas_por_dia/);

    // O dia SEGUINTE não herdou a cota gasta: o teto é por dia local do serviço.
    expect(await conferir(tipo, semana(1, "17:00:00Z"))).toMatchObject({ available: true });
  });

  it("duas reservas concorrentes com uma vaga de cota restante: só uma passa", async () => {
    const tipo = await servico(2);
    await reservar(tipo, semana(2, "17:00:00Z")); // uma de duas já gasta

    const resultados = await Promise.allSettled([
      reservar(tipo, semana(2, "18:00:00Z")),
      reservar(tipo, semana(2, "19:00:00Z")),
    ]);
    const aceitas = resultados.filter((r) => r.status === "fulfilled");
    const recusadas = resultados.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(aceitas).toHaveLength(1);
    expect(recusadas).toHaveLength(1);
    expect(String(recusadas[0]?.reason)).toContain("teto_de_vagas_por_dia");

    // E o banco confirma: a cota do dia ficou cheia, sem terceira reserva.
    const { rows } = await pool.query("select count(*)::int n from calendar_appointments where organization_id=$1 and event_type_id=$2 and status in ('pending','confirmed')", [tenantA.org, tipo]);
    expect(rows[0].n).toBe(2);
  });

  it("remarcar dentro do mesmo dia não gasta uma segunda vaga (p_ignore sai da conta)", async () => {
    const tipo = await servico(2);
    const primeira = await reservar(tipo, semana(5, "17:00:00Z"));
    await reservar(tipo, semana(5, "18:00:00Z")); // a cota do dia está cheia (2 de 2)

    // Mover a primeira para as 16h locais do MESMO dia: ela não pode contar a si mesma.
    const { rows: [linha] } = await pool.query("select id,revision from calendar_appointments where organization_id=$1 and id=$2", [tenantA.org, primeira.id]);
    await pool.query("select fn_appointment_change_core($1,$2,$3,$4::jsonb,false,null)", [tenantA.org, linha.id, linha.revision,
      JSON.stringify({ starts_at: semana(5, "19:00:00Z") })]);
    const { rows: [movida] } = await pool.query("select starts_at from calendar_appointments where id=$1", [linha.id]);
    expect(new Date(movida.starts_at).toISOString()).toBe(new Date(semana(5, "19:00:00Z")).toISOString());

    // E a cota continua cheia para uma TERCEIRA reserva no mesmo dia.
    await expect(reservar(tipo, semana(5, "20:00:00Z"))).rejects.toThrow(/teto_de_vagas_por_dia/);
  });

  it("o dia é o do FUSO DO SERVIÇO, não o dia UTC", async () => {
    // Serviço em Tóquio (UTC+9): 16:00Z já é quarta 01h local e 13:00Z ainda é terça 22h local —
    // o mesmo dia UTC, dois dias locais. Com teto 1, as duas cabem; contar pelo dia UTC
    // poria a reserva das 16:00Z na cota da terça e recusaria as 13:00Z.
    const tipo = randomUUID();
    await pool.query("insert into calendar_event_types(id,organization_id,name,slug,duration_minutes,minimum_notice_minutes,service_enabled,booking_mode,service_timezone,teto_de_vagas_por_dia) values($1::uuid,$2,'Procedimento fictício',$1::text,30,0,true,'individual','Asia/Tokyo',1)", [tipo, tenantA.org]);
    await pool.query("insert into calendar_service_schedule(organization_id,event_type_id,weekday,timing_kind,start_minute) values($1,$2,2,'fixed',1320),($1,$2,3,'fixed',60)", [tenantA.org, tipo]);
    await pool.query("insert into calendar_service_professionals(organization_id,event_type_id,user_id,position) values($1,$2,$3,0)", [tenantA.org, tipo, tenantA.manager]);

    await reservar(tipo, semana(4, "16:00:00Z"));
    expect(await conferir(tipo, semana(4, "13:00:00Z"))).toMatchObject({ available: true });
  });

  it("controle: serviço sem teto (NULL) continua oferecendo e gravando o dia inteiro", async () => {
    const tipo = await servico(null);
    await reservar(tipo, semana(3, "17:00:00Z"));
    await reservar(tipo, semana(3, "18:00:00Z"));
    expect(await conferir(tipo, semana(3, "19:00:00Z"))).toMatchObject({ available: true });
    await reservar(tipo, semana(3, "19:00:00Z"));
    expect(await conferir(tipo, semana(3, "20:00:00Z"))).toMatchObject({ available: true });
  });
});
