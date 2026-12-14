/**
 * ORDEM DE PREFERÊNCIA ENTRE PROFISSIONAIS LIVRES (#5889).
 *
 * Hoje a agenda por serviço desempata pelo `user_id` (UUID aleatório): com dois
 * profissionais livres no mesmo horário, vence o de id menor — sem relação com
 * o negócio e sem como mudar.
 *
 * O que esta cerca prova, no PostgreSQL de verdade (nunca em dublê):
 *
 *   RED  — não existe onde gravar a ordem, e quem tem o id menor sempre ganha.
 *   GREEN — a posição gravada pela configuração decide o desempate:
 *           (a) a preferida atende mesmo com o id MAIOR;
 *           (b) quem não está na lista entra depois, na ordem de hoje (user_id);
 *           (c) preferência não fura bloqueio do profissional nem do serviço;
 *           (d) preferência não fura ocupação: livre a preferida? só então ela;
 *           (e) recurso ocupado continua RECUSANDO, mesmo com profissional livre;
 *           (f) a configuração grava a posição e a leitura devolve a mesma ordem.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dia = new Date();
dia.setUTCHours(0, 0, 0, 0);
dia.setUTCDate(dia.getUTCDate() + ((2 - dia.getUTCDay() + 7) % 7 || 7));
function em(hora: string, dias = 0): string {
  const alvo = new Date(dia);
  alvo.setUTCDate(alvo.getUTCDate() + dias);
  return `${alvo.toISOString().slice(0, 10)}T${hora}`;
}
// 17:00Z = 14:00 em America/Sao_Paulo; a programação da fixture é 840 (14:00 local).
const at = em("17:00:00Z");
const agora = new Date().toISOString();
// Cada caso usa uma TERÇA diferente: profissional e aparelho são globais na
// organização, e a reserva/bloqueio de um caso não pode contaminar o seguinte.
const semana = (n: number) => em("17:00:00Z", 7 * n);
const fimDaSemana = (n: number) => em("18:00:00Z", 7 * n);

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres` });
const tenant = () => ({ org: randomUUID(), manager: randomUUID() });
const tenantA = tenant();

// UUIDs escolhidos de propósito: PREFERIDA tem o id MAIOR. Na régua de hoje
// (order by user_id) ela perde de OUTRA — é exatamente o defeito do relato.
const PREFERIDA = "f0000000-0000-4000-8000-000000000001";
const OUTRA = "10000000-0000-4000-8000-000000000002";
const SEM_POSICAO_MENOR = "20000000-0000-4000-8000-000000000003";
const SEM_POSICAO_MAIOR = "30000000-0000-4000-8000-000000000004";

beforeAll(async () => {
  await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Clínica fictícia','Clínica fictícia')", [tenantA.org]);
  for (const pessoa of [tenantA.manager, PREFERIDA, OUTRA, SEM_POSICAO_MENOR, SEM_POSICAO_MAIOR]) {
    await pool.query("insert into auth.users(id,email) values($1,$2)", [pessoa, `${pessoa}@example.test`]);
    await pool.query("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,$3,now())", [tenantA.org, pessoa, pessoa === tenantA.manager ? "manager" : "agent"]);
    await pool.query(`insert into attendant_availability(organization_id,user_id,is_available,capacity,schedule)
      values($1,$2,true,5,$3::jsonb)`, [tenantA.org, pessoa, JSON.stringify({ timezone: "America/Sao_Paulo", windows: [{ dow: 2, start: "08:00", end: "18:00" }] })]);
  }
});
afterAll(() => pool.end());

/** Serviço individual com um horário fixo às 14:00 local da próxima terça. */
async function servico(org: string): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into calendar_event_types(id,organization_id,name,slug,duration_minutes,minimum_notice_minutes,service_enabled,booking_mode) values($1::uuid,$2,'Procedimento fictício',$1::text,30,0,true,'individual')", [id, org]);
  await pool.query("insert into calendar_service_schedule(organization_id,event_type_id,weekday,timing_kind,start_minute) values($1,$2,2,'fixed',840)", [org, id]);
  return id;
}
async function profissional(org: string, tipo: string, pessoa: string, posicao: number | null) {
  await pool.query("insert into calendar_service_professionals(organization_id,event_type_id,user_id,position) values($1,$2,$3,$4)", [org, tipo, pessoa, posicao]);
}
async function contato(org: string): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'Pessoa fictícia')", [id, org]);
  return id;
}
async function consultar(org: string, tipo: string, quando = at) {
  const { rows } = await pool.query("select fn_calendar_service_check($1,$2,$3,null,null,$4) r", [org, tipo, quando, agora]);
  return rows[0].r as { available: boolean; reason: string | null; owner_user_id: string | null; available_professionals?: number };
}
async function reservar(org: string, tipo: string, quem: string, quando = at) {
  const { rows } = await pool.query("select fn_calendar_service_book($1,$2,$3::jsonb) r", [org,
    { type: "user", id: tenantA.manager }, JSON.stringify({ event_type_id: tipo, starts_at: quando, contact_id: await contato(org), operation_key: randomUUID(), owner_user_id: quem })]);
  return rows[0].r;
}

describe("ordem de preferência entre profissionais livres", () => {
  it("a posição vence o UUID: a preferida atende mesmo tendo o id maior", async () => {
    const tipo = await servico(tenantA.org);
    await profissional(tenantA.org, tipo, PREFERIDA, 0);
    await profissional(tenantA.org, tipo, OUTRA, 1);

    const r = await consultar(tenantA.org, tipo, semana(0));
    expect(r).toMatchObject({ available: true, owner_user_id: PREFERIDA, available_professionals: 2 });
    // O mesmo horário reservado pelo produto grava a preferida.
    const reserva = await reservar(tenantA.org, tipo, PREFERIDA, semana(0));
    expect(reserva.owner_user_id).toBe(PREFERIDA);
  });

  it("quem não está na lista entra depois, na ordem determinística de hoje", async () => {
    const tipo = await servico(tenantA.org);
    await profissional(tenantA.org, tipo, PREFERIDA, 0);
    await profissional(tenantA.org, tipo, SEM_POSICAO_MENOR, null);
    await profissional(tenantA.org, tipo, SEM_POSICAO_MAIOR, null);

    expect((await consultar(tenantA.org, tipo, semana(1))).owner_user_id).toBe(PREFERIDA);

    // Só quem não tem posição: desempate de hoje (user_id), sem inventar ordem.
    const semLista = await servico(tenantA.org);
    await profissional(tenantA.org, semLista, SEM_POSICAO_MAIOR, null);
    await profissional(tenantA.org, semLista, SEM_POSICAO_MENOR, null);
    expect((await consultar(tenantA.org, semLista, semana(2))).owner_user_id).toBe(SEM_POSICAO_MENOR);
  });

  it("a preferência NÃO fura bloqueio: bloqueada a preferida, a outra atende; bloqueado o serviço, recusa", async () => {
    const tipo = await servico(tenantA.org);
    await profissional(tenantA.org, tipo, PREFERIDA, 0);
    await profissional(tenantA.org, tipo, OUTRA, 1);

    await pool.query(`insert into calendar_service_blocks(organization_id,scope_kind,owner_user_id,starts_at,ends_at,reason,operation_key)
      values($1,'professional',$2,$3,$4,'Bloqueio fictício',$5)`, [tenantA.org, PREFERIDA, semana(3), fimDaSemana(3), randomUUID()]);
    expect((await consultar(tenantA.org, tipo, semana(3))).owner_user_id).toBe(OUTRA);

    const bloqueado = await servico(tenantA.org);
    await profissional(tenantA.org, bloqueado, PREFERIDA, 0);
    await pool.query(`insert into calendar_service_blocks(organization_id,event_type_id,scope_kind,starts_at,ends_at,reason,operation_key)
      values($1,$2,'service',$3,$4,'Bloqueio fictício',$5)`, [tenantA.org, bloqueado, semana(4), fimDaSemana(4), randomUUID()]);
    expect(await consultar(tenantA.org, bloqueado, semana(4))).toMatchObject({ available: false, reason: "blocked" });
  });

  it("a preferência NÃO fura ocupação: com a preferida ocupada, a outra atende", async () => {
    const tipo = await servico(tenantA.org);
    await profissional(tenantA.org, tipo, PREFERIDA, 0);
    await profissional(tenantA.org, tipo, OUTRA, 1);
    await reservar(tenantA.org, tipo, PREFERIDA, semana(5));

    expect((await consultar(tenantA.org, tipo, semana(5))).owner_user_id).toBe(OUTRA);
  });

  it("recurso ocupado continua RECUSANDO, mesmo com profissional livre e preferência definida", async () => {
    const tipo = await servico(tenantA.org);
    const recurso = randomUUID();
    await pool.query("insert into calendar_resources(id,organization_id,name,capacity) values($1,$2,'Aparelho fictício',1)", [recurso, tenantA.org]);
    await pool.query("insert into calendar_service_resources(organization_id,event_type_id,resource_id,units) values($1,$2,$3,1)", [tenantA.org, tipo, recurso]);
    await profissional(tenantA.org, tipo, PREFERIDA, 0);
    await profissional(tenantA.org, tipo, OUTRA, 1);

    // Outro serviço que usa o MESMO aparelho ocupa o horário.
    const outroTipo = await servico(tenantA.org);
    await pool.query("insert into calendar_service_resources(organization_id,event_type_id,resource_id,units) values($1,$2,$3,1)", [tenantA.org, outroTipo, recurso]);
    await profissional(tenantA.org, outroTipo, OUTRA, 0);
    await reservar(tenantA.org, outroTipo, OUTRA, semana(6));

    expect(await consultar(tenantA.org, tipo, semana(6))).toMatchObject({ available: false, reason: "resource_unavailable" });
  });

  it("a configuração grava a posição da ordem salva e a leitura devolve a mesma ordem", async () => {
    const tipo = await servico(tenantA.org);
    const revision = (await pool.query("select service_revision from calendar_event_types where id=$1", [tipo])).rows[0].service_revision;
    const config = {
      event_type_id: tipo, expected_revision: revision, service_enabled: true, is_active: true,
      booking_mode: "individual", service_capacity: null, service_timezone: "America/Sao_Paulo",
      service_publication_mode: "none", destination_calendar_id: null,
      professionals: [OUTRA, PREFERIDA], resources: [], calendar_sources: [],
      schedule: [{ weekday: 2, on_date: null, timing_kind: "fixed", start_minute: 840, end_minute: null, duration_minutes: null, capacity_rule: "inherit", capacity_limit: null }],
    };
    await pool.query("select fn_calendar_service_configure($1,$2,$3::jsonb)", [tenantA.org, { type: "user", id: tenantA.manager }, JSON.stringify(config)]);

    const posicoes = await pool.query("select user_id,position from calendar_service_professionals where organization_id=$1 and event_type_id=$2 order by position", [tenantA.org, tipo]);
    expect(posicoes.rows).toEqual([{ user_id: OUTRA, position: 0 }, { user_id: PREFERIDA, position: 1 }]);
    const lido = await pool.query("select fn_calendar_service_read($1,$2) professionals", [tenantA.org, tipo]);
    expect(lido.rows[0].professionals.professionals).toEqual([OUTRA, PREFERIDA]);
    expect(await consultar(tenantA.org, tipo, semana(7))).toMatchObject({ owner_user_id: OUTRA });

    // Reordenar na tela é reordenar o array: a posição troca e o desempate junto.
    const revision2 = (await pool.query("select service_revision from calendar_event_types where id=$1", [tipo])).rows[0].service_revision;
    await pool.query("select fn_calendar_service_configure($1,$2,$3::jsonb)", [tenantA.org, { type: "user", id: tenantA.manager }, JSON.stringify({ ...config, expected_revision: revision2, professionals: [PREFERIDA, OUTRA] })]);
    expect(await consultar(tenantA.org, tipo, semana(7))).toMatchObject({ owner_user_id: PREFERIDA });
  });
});
