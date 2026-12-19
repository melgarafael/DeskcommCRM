import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * #5263 — UMA RESERVA EXTERNA OCUPA UMA VAGA, NÃO A AGENDA INTEIRA.
 *
 * `fn_calendar_service_google_state` respondia só "existe evento opaco no
 * intervalo?" (`busy`) e `fn_calendar_service_check` devolvia `blocked` por
 * existência. Numa clínica com 2 profissionais e 2 salas, UMA reserva feita pelo
 * site na agenda Google compartilhada derrubava o serviço inteiro às 16h: o
 * agente respondia "16h ocupado" com profissional e sala livres.
 *
 * A régua aqui é a do produto, não uma capacidade inventada:
 *
 *   * a contagem por vaga é uma OPÇÃO POR SERVIÇO (`google_event_uses_slot`),
 *     desligada por padrão; desligada, o evento opaco bloqueia o serviço como
 *     antes da #5263;
 *   * ligada, no modo "Individual por profissional", as vagas livres são os
 *     profissionais livres — TODOS os elegíveis, inclusive com `p_owner`
 *     preenchido — e cada evento externo simultâneo consome UMA delas;
 *   * ligada, no modo "Coletivo com capacidade": o evento externo soma em
 *     `occupied`, como uma reserva de uma pessoa; o teto continua sendo o do
 *     serviço.
 *   * sem agenda Google ligada ao serviço, nada muda.
 *   * `busy` continua existindo (ao lado da contagem) para quem só olha o
 *     booleano.
 *
 * Profissionais são criados POR SERVIÇO: uma reserva de um caso não pode tornar a
 * profissional indisponível no caso seguinte, ou o vermelho mediria a ordem dos
 * testes em vez da regra.
 *
 * Próxima terça-feira: a reserva usa o relógio real do banco, não uma data que
 * vence no CI.
 */
const diaDaAula = new Date();
diaDaAula.setUTCHours(0, 0, 0, 0);
diaDaAula.setUTCDate(diaDaAula.getUTCDate() + ((2 - diaDaAula.getUTCDay() + 7) % 7 || 7));
function em(hora: string): string {
  return `${diaDaAula.toISOString().slice(0, 10)}T${hora}`;
}

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres` });
const org = randomUUID();
const gerente = randomUUID();
const at = em("17:00:00Z");
const fim = em("17:40:00Z");
const now = new Date().toISOString();

beforeAll(async () => {
  await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Clínica fictícia','Clínica fictícia')", [org]);
  await pool.query("insert into auth.users(id,email) values($1,$2)", [gerente, `${gerente}@example.test`]);
  await pool.query("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,'manager',now())", [org, gerente]);
});
async function profissional() {
  const user = randomUUID();
  await pool.query("insert into auth.users(id,email) values($1,$2)", [user, `${user}@example.test`]);
  await pool.query("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,'agent',now())", [org, user]);
  await pool.query("insert into attendant_availability(organization_id,user_id,is_available,schedule) values($1,$2,true,$3)",
    [org, user, { timezone: "America/Sao_Paulo", windows: [{ dow: 2, start: "08:00", end: "18:00" }] }]);
  return user;
}
afterAll(() => pool.end());

async function servico(mode: "individual" | "collective_limited", capacity: number | null = null, usesSlot: boolean | null = true) {
  const id = randomUUID();
  if (usesSlot === null)
    await pool.query("insert into calendar_event_types(id,organization_id,name,slug,duration_minutes,minimum_notice_minutes,service_enabled,booking_mode,service_capacity) values($1::uuid,$2,'Consulta fictícia',$1::text,40,0,true,$3,$4)",
      [id, org, mode, capacity]);
  else
    await pool.query("insert into calendar_event_types(id,organization_id,name,slug,duration_minutes,minimum_notice_minutes,service_enabled,booking_mode,service_capacity,google_event_uses_slot) values($1::uuid,$2,'Consulta fictícia',$1::text,40,0,true,$3,$4,$5)",
      [id, org, mode, capacity, usesSlot]);
  await pool.query("insert into calendar_service_schedule(organization_id,event_type_id,weekday,timing_kind,start_minute) values($1,$2,2,'fixed',840)", [org, id]);
  const profissionais = mode === "individual" ? [await profissional(), await profissional()] : [];
  for (const user of profissionais)
    await pool.query("insert into calendar_service_professionals(organization_id,event_type_id,user_id) values($1,$2,$3)", [org, id, user]);
  return { id, profissionais };
}

/** Agenda Google compartilhada ("Site"): fonte do serviço, não a agenda pessoal de ninguém. */
async function agendaCompartilhada(id: string) {
  const connection = randomUUID();
  const calendar = randomUUID();
  await pool.query("insert into calendar_connections(id,organization_id,user_id,account_email,status) values($1,$2,$3,$4,'healthy')", [connection, org, gerente, `site-${connection}@example.test`]);
  await pool.query("insert into calendar_connection_calendars(id,organization_id,connection_id,external_calendar_id,name,access_role,available,counts_for_conflicts,last_sync_at,sync_coverage) values($1::uuid,$2,$3,$1::text,'Site','owner',true,false,now(),jsonb_build_object('window_start',now()-interval '1 day','window_end',now()+interval '30 days'))",
    [calendar, org, connection]);
  await pool.query("insert into calendar_service_calendar_sources(organization_id,event_type_id,calendar_id) values($1,$2,$3)", [org, id, calendar]);
  return { connection, calendar };
}

/** Evento que o sistema externo criou lá: opaco, confirmado, das 16h às 16h40 locais. */
async function reservaExterna(agenda: { connection: string; calendar: string }, sufixo: string, inicio = at, termino = fim) {
  await pool.query("insert into calendar_external_events(organization_id,connection_id,external_calendar_id,external_event_id,title,starts_at,ends_at,status,transparency) values($1,$2,$3,$4,'Reserva do site',$5,$6,'confirmed','opaque')",
    [org, agenda.connection, agenda.calendar, `site-${sufixo}`, inicio, termino]);
}

async function check(id: string, start = at, owner: string | null = null) {
  const { rows } = await pool.query("select fn_calendar_service_check($1,$2,$3,$4::uuid,null,$5) result", [org, id, start, owner, now]);
  return rows[0].result;
}

async function contato() {
  const id = randomUUID();
  await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'Pessoa fictícia')", [id, org]);
  return id;
}

async function reservar(id: string, operationKey = randomUUID()) {
  const { rows } = await pool.query("select fn_calendar_service_book($1,$2,$3) r", [org, { type: "user", id: gerente },
    { event_type_id: id, starts_at: at, contact_id: await contato(), operation_key: operationKey }]);
  return rows[0].r;
}

describe("uma reserva externa na agenda Google compartilhada ocupa uma vaga, não o serviço", () => {
  it("com 2 profissionais livres e 1 reserva externa, o horário continua oferecido e o agendamento passa", async () => {
    const { id } = await servico("individual");
    const agenda = await agendaCompartilhada(id);
    await reservaExterna(agenda, "unica");

    // Vermelho antes do conserto: `blocked` por existência de evento opaco.
    // O evento externo ocupa UMA das duas vagas: remaining_capacity 1.
    expect(await check(id)).toMatchObject({ available: true, booking_mode: "individual", occupied: 1, remaining_capacity: 1 });

    const reserva = await reservar(id);
    expect(reserva.id).toBeTruthy();
    expect(reserva.owner_user_id).toBeTruthy();

    // A vaga que sobrou foi consumida: a segunda reserva no mesmo horário não cabe.
    expect(await check(id)).toMatchObject({ available: false, reason: "capacity_reached", occupied: 2, capacity_limit: 2 });
  });

  it("quando as vagas acabam, a reserva externa volta a bloquear", async () => {
    const { id } = await servico("individual");
    const agenda = await agendaCompartilhada(id);
    await reservaExterna(agenda, "a");
    await reservaExterna(agenda, "b");

    expect(await check(id)).toMatchObject({ available: false, reason: "capacity_reached", occupied: 2, capacity_limit: 2 });
  });

  it("com o profissional escolhido explicitamente, as vagas continuam contadas sobre todos os profissionais e duas reservas externas esgotam as duas", async () => {
    const { id, profissionais } = await servico("individual");
    const agenda = await agendaCompartilhada(id);
    await reservaExterna(agenda, "dono-a");
    await reservaExterna(agenda, "dono-b");

    // Vermelho antes do conserto: o dono explícito estreitava o laço e devolvia available: true.
    expect(await check(id, at, profissionais[0])).toMatchObject({ available: false, reason: "capacity_reached", occupied: 2, capacity_limit: 2 });
  });

  it("com o profissional escolhido livre e uma reserva externa, o dono é respeitado e a vaga restante é dele", async () => {
    const { id, profissionais } = await servico("individual");
    const agenda = await agendaCompartilhada(id);
    await reservaExterna(agenda, "dono-livre");

    expect(await check(id, at, profissionais[0])).toMatchObject({
      available: true, owner_user_id: profissionais[0], occupied: 1, remaining_capacity: 1, booking_mode: "individual",
    });
  });

  it("a contagem por vaga só vale com a opção do serviço ligada; desligada, bloqueia como hoje", async () => {
    const { id } = await servico("individual", null, null);
    const agenda = await agendaCompartilhada(id);
    await reservaExterna(agenda, "opcao-desligada");

    // Padrão da coluna é falso: uma reserva externa bloqueia o serviço inteiro, como antes da #5263.
    expect(await check(id)).toMatchObject({ available: false, reason: "blocked" });

    await pool.query("update calendar_event_types set google_event_uses_slot=true where id=$1", [id]);
    expect(await check(id)).toMatchObject({ available: true, occupied: 1, remaining_capacity: 1 });
  });

  it("o modo coletivo desconta a reserva externa do teto de pessoas, sem inventar capacidade", async () => {
    const { id } = await servico("collective_limited", 2);
    const agenda = await agendaCompartilhada(id);
    await reservaExterna(agenda, "coletiva");

    // 1 evento externo ocupa 1 pessoa das 2: ainda cabe a reserva do agente.
    expect(await check(id)).toMatchObject({ available: true, occupied: 1, capacity_limit: 2, remaining_capacity: 1 });
    await reservar(id);
    expect(await check(id)).toMatchObject({ available: false, reason: "capacity_reached", occupied: 2 });

    const cheia = await servico("collective_limited", 1);
    await reservaExterna(await agendaCompartilhada(cheia.id), "cheia");
    expect(await check(cheia.id)).toMatchObject({ available: false, reason: "capacity_reached", occupied: 1, capacity_limit: 1 });
  });

  it("sem agenda Google ligada ao serviço, o resultado é o de antes", async () => {
    const { id } = await servico("individual");
    expect(await check(id)).toMatchObject({ available: true, occupied: 0, remaining_capacity: 2 });
    const { rows } = await pool.query("select fn_calendar_service_google_state($1,$2,null,$3,$4) r", [org, id, at, fim]);
    expect(rows[0].r).toMatchObject({ coverage_verified: true, busy: false, busy_count: 0, service_busy_count: 0, owner_busy_count: 0, source_count: 0 });
  });

  it("quem só olha a chave `busy` continua vendo o evento, e a contagem acompanha", async () => {
    const { id, profissionais } = await servico("individual");
    const agenda = await agendaCompartilhada(id);
    await reservaExterna(agenda, "compat");

    const servicoInteiro = (await pool.query("select fn_calendar_service_google_state($1,$2,null,$3,$4) r", [org, id, at, fim])).rows[0].r;
    expect(servicoInteiro).toMatchObject({ busy: true, busy_count: 1, service_busy_count: 1, owner_busy_count: 0 });

    // A agenda compartilhada não é a agenda pessoal da profissional: para ela, o
    // evento do site não aparece como ocupação própria (era isso que a tirava da
    // lista de disponíveis e derrubava metade da capacidade).
    const daProfissional = (await pool.query("select fn_calendar_service_google_state($1,$2,$3,$4,$5) r", [org, id, profissionais[0], at, fim])).rows[0].r;
    expect(daProfissional).toMatchObject({ busy: true, busy_count: 1, owner_busy_count: 0 });
  });
});

/**
 * A OPÇÃO CONVIVE COM O QUE A MAIN JÁ TINHA NAS MESMAS FUNÇÕES.
 *
 * `fn_calendar_service_check`, `_configure` e `_read` foram redefinidas pela 9706
 * (ordem de preferência dos profissionais, #5889) e pela 9726 (teto de vagas por
 * dia, #5369) enquanto esta mudança esperava. A 9746 parte dessas definições; um
 * corpo copiado de antes delas apagaria as duas regras sem acusar conflito de
 * texto. Cada caso abaixo fica vermelho se uma delas sumir.
 */
describe("a contagem por vaga não apaga o teto por dia nem a ordem de preferência", () => {
  async function terceiraProfissional(id: string) {
    const user = await profissional();
    await pool.query("insert into calendar_service_professionals(organization_id,event_type_id,user_id) values($1,$2,$3)", [org, id, user]);
    return user;
  }

  it("com a opção ligada e vaga sobrando, o teto de vagas do dia continua recusando", async () => {
    const { id } = await servico("individual");
    await terceiraProfissional(id);
    await pool.query("update calendar_event_types set teto_de_vagas_por_dia=1 where id=$1", [id]);
    await reservaExterna(await agendaCompartilhada(id), "teto");

    // 3 profissionais livres, 1 evento externo: sobram 2 vagas. O evento externo não gasta a cota do dia.
    expect(await check(id)).toMatchObject({ available: true, occupied: 1, remaining_capacity: 2 });
    await reservar(id);

    // Ainda sobra 1 vaga no horário (3 − 1 reserva − 1 externa), mas a cota do dia acabou.
    expect(await check(id)).toMatchObject({ available: false, reason: "teto_de_vagas_por_dia", occupied: 1, capacity_limit: 1 });

    // CONTROLE: sem o teto, o mesmo horário é oferecido — quem recusou acima foi a cota, não a contagem.
    await pool.query("update calendar_event_types set teto_de_vagas_por_dia=null where id=$1", [id]);
    expect(await check(id)).toMatchObject({ available: true, remaining_capacity: 1 });
  });

  it("com a opção ligada, quem atende é a primeira da ordem da clínica, não o menor UUID", async () => {
    const { id, profissionais } = await servico("individual", null, false);
    const [menor, maior] = [...profissionais].sort();
    // A preferida é a de MAIOR uuid: a ordem por `user_id` escolheria a outra.
    await pool.query("update calendar_service_professionals set position=case when user_id=$3 then 0 else 1 end where organization_id=$1 and event_type_id=$2", [org, id, maior]);

    // CONTROLE (opção desligada, sem evento): é a regra da 9706, sem mudança.
    expect(await check(id)).toMatchObject({ available: true, owner_user_id: maior });

    await pool.query("update calendar_event_types set google_event_uses_slot=true where id=$1", [id]);
    await reservaExterna(await agendaCompartilhada(id), "ordem");
    expect(await check(id)).toMatchObject({ available: true, owner_user_id: maior, remaining_capacity: 1 });
    // O dono explícito segue respeitado, mesmo não sendo o primeiro da ordem.
    expect(await check(id, at, menor)).toMatchObject({ available: true, owner_user_id: menor });
  });

  it("configure grava a opção junto do teto e da ordem, e gravar sem as chaves não apaga nenhum dos três", async () => {
    const { id, profissionais } = await servico("individual", null, null);
    const [menor, maior] = [...profissionais].sort();
    const revisao = async () => Number((await pool.query("select service_revision from calendar_event_types where id=$1", [id])).rows[0].service_revision);
    const config = {
      event_type_id: id, service_enabled: true, booking_mode: "individual", service_capacity: null,
      service_timezone: "America/Sao_Paulo", service_publication_mode: "none", professionals: [maior, menor],
      resources: [], calendar_sources: [],
      schedule: [{ weekday: 2, timing_kind: "fixed", start_minute: 840, end_minute: null, duration_minutes: null, capacity_rule: "inherit", capacity_limit: null }],
    };
    const configurar = async (extra: Record<string, unknown>) =>
      (await pool.query("select fn_calendar_service_configure($1,$2::jsonb,$3::jsonb) r", [org, { type: "user", id: gerente },
        JSON.stringify({ ...config, ...extra, expected_revision: await revisao() })])).rows[0].r;

    expect(await configurar({ teto_de_vagas_por_dia: 3, google_event_uses_slot: true }))
      .toMatchObject({ teto_de_vagas_por_dia: 3, google_event_uses_slot: true, professionals: [maior, menor] });

    // Payload de quem ainda não conhece as duas chaves: o que estava gravado fica.
    await configurar({});
    const lido = (await pool.query("select fn_calendar_service_read($1,$2) r", [org, id])).rows[0].r;
    expect(lido).toMatchObject({ teto_de_vagas_por_dia: 3, google_event_uses_slot: true, professionals: [maior, menor] });

    expect(await configurar({ google_event_uses_slot: false })).toMatchObject({ teto_de_vagas_por_dia: 3, google_event_uses_slot: false });
  });
});
