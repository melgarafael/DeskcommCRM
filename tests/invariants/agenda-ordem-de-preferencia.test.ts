import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * ORDEM DE PREFERÊNCIA ENTRE PROFISSIONAIS LIVRES NO MESMO HORÁRIO (#5889).
 *
 * O que a issue mediu, e o que este arquivo trava:
 *
 *   * `calendar_service_professionals` tinha só organização, serviço e usuário —
 *     não havia onde guardar uma ordem;
 *   * `fn_calendar_service_check` percorria o laço de profissionais com
 *     `order by user_id` e escolhia `available_owners[1]`: com as duas livres,
 *     quem atendia era o UUID menor, um critério sem relação com o negócio;
 *   * a escrita (a configuração do serviço) apagava e reinseria na ordem do
 *     array, mas a posição não era coluna — a releitura voltava em ordem de id.
 *
 * A regra provada aqui, no PostgreSQL de verdade (nunca em dublê):
 *
 *   (a) com a titular em `position` 0 e a segunda em 1, as duas livres, quem
 *       atende é a TITULAR — inclusive com `user_id` MAIOR;
 *   (b) com as duas em 0 (o estado de todo banco existente, porque o default
 *       preenche as linhas antigas), vence o menor `user_id` — o desempate de
 *       hoje, sem regressão para quem nunca salvou ordem;
 *   (c) a escrita grava `0, 1, …` na ordem do array recebido e a leitura
 *       devolve essa ordem (o wire continua array de UUIDs);
 *   (d) a ordem é do serviço e da organização: configurar um serviço no outro
 *       tenant não mexe em nada aqui.
 *
 * Fora desta cerca, de propósito: a tela Programação (reordenar por arrastar) e
 * `crm_find_free_slots` dizendo quem atende — fatias separadas.
 */
const diaDaAula = new Date();
diaDaAula.setUTCHours(0, 0, 0, 0);
diaDaAula.setUTCDate(diaDaAula.getUTCDate() + ((2 - diaDaAula.getUTCDay() + 7) % 7 || 7));
// 17:00Z = 14:00 em America/Sao_Paulo; a programação da fixture é 840 (14:00 local).
const at = `${diaDaAula.toISOString().slice(0, 10)}T17:00:00Z`;
const agora = new Date().toISOString();

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres` });
const tenant = () => ({ org: randomUUID(), manager: randomUUID(), viewer: randomUUID() });
const tenants = [tenant(), tenant()] as const;

beforeAll(async () => {
  for (const t of tenants) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Clínica fictícia','Clínica fictícia')", [t.org]);
    for (const role of ["manager", "viewer"] as const) {
      await pool.query("insert into auth.users(id,email) values($1,$2)", [t[role], `${t[role]}@example.test`]);
      await pool.query("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,$3,now())", [t.org, t[role], role]);
    }
  }
});
afterAll(() => pool.end());

/** O par de profissionais do tenant, com o MAIOR id primeiro: é ele que o id escolheria por último. */
function dupla(t: { manager: string; viewer: string }) {
  return t.manager < t.viewer ? { menor: t.manager, maior: t.viewer } : { menor: t.viewer, maior: t.manager };
}

async function servicoIndividual(org: string): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into calendar_event_types(id,organization_id,name,slug,duration_minutes,minimum_notice_minutes,service_enabled,booking_mode) values($1::uuid,$2,'Procedimento fictício',$1::text,40,0,true,'individual')", [id, org]);
  await pool.query("insert into calendar_service_schedule(organization_id,event_type_id,weekday,timing_kind,start_minute) values($1,$2,2,'fixed',840)", [org, id]);
  return id;
}

/** Jornada que cobre o horário da fixture — sem ela ninguém está livre. */
async function comJornada(org: string, ...pessoas: string[]) {
  for (const pessoa of pessoas)
    await pool.query("insert into attendant_availability(organization_id,user_id,is_available,schedule) values($1,$2,true,$3) on conflict(organization_id,user_id) do update set is_available=true,schedule=excluded.schedule", [org, pessoa, { timezone: "America/Sao_Paulo", windows: [{ dow: 2, start: "08:00", end: "18:00" }] }]);
}

/** A tabela de ligação, com a posição explícita — é o estado que a configuração grava. */
async function habilitar(org: string, tipo: string, ordem: Array<[string, number]>) {
  for (const [pessoa, position] of ordem)
    await pool.query("insert into calendar_service_professionals(organization_id,event_type_id,user_id,position) values($1,$2,$3,$4)", [org, tipo, pessoa, position]);
}

async function check(org: string, tipo: string) {
  const { rows } = await pool.query("select fn_calendar_service_check($1,$2,$3,null,null,$4) result", [org, tipo, at, agora]);
  return rows[0].result as { available: boolean; owner_user_id: string | null; reason?: string };
}

async function leitura(org: string, tipo: string) {
  const { rows } = await pool.query("select fn_calendar_service_read($1,$2) result", [org, tipo]);
  return rows[0].result as { professionals: string[] };
}

async function configurar(org: string, tipo: string, profissionais: string[]) {
  const revisao = Number((await pool.query("select service_revision from calendar_event_types where id=$1", [tipo])).rows[0].service_revision);
  const config = { event_type_id: tipo, expected_revision: revisao, service_enabled: true, booking_mode: "individual", service_timezone: "America/Sao_Paulo", professionals: profissionais, resources: [], calendar_sources: [], schedule: [{ weekday: 2, timing_kind: "fixed", start_minute: 840 }] };
  const { rows } = await pool.query("select fn_calendar_service_configure($1,$2,$3) result", [org, { type: "user", id: org === tenants[0].org ? tenants[0].manager : tenants[1].manager }, config]);
  return rows[0].result as { professionals: string[] };
}

describe("ordem de preferência entre profissionais livres na agenda por serviço", () => {
  it("controle: a coluna existe, com default 0 e não nula — sem ela nada abaixo mede ordem", async () => {
    const { rows } = await pool.query(`select column_name, is_nullable, column_default from information_schema.columns
      where table_schema='public' and table_name='calendar_service_professionals' and column_name='position'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ is_nullable: "NO", column_default: "0" });
  });

  it("(a) a titular salva em position 0 vence — mesmo com o user_id MAIOR", async () => {
    const org = tenants[0].org;
    const { menor, maior } = dupla(tenants[0]);
    const tipo = await servicoIndividual(org);
    await comJornada(org, menor, maior);
    await habilitar(org, tipo, [[maior, 0], [menor, 1]]);

    // As duas estão livres: o que decide é a posição, não o id.
    const resultado = await check(org, tipo);
    expect(resultado).toMatchObject({ available: true, owner_user_id: maior });
    expect(resultado.owner_user_id).not.toBe(menor);
  });

  it("(b) com as duas em 0 (banco de hoje), vence o menor user_id — sem regressão", async () => {
    const org = tenants[1].org;
    const { menor, maior } = dupla(tenants[1]);
    const tipo = await servicoIndividual(org);
    await comJornada(org, menor, maior);
    await habilitar(org, tipo, [[maior, 0], [menor, 0]]);

    expect(await check(org, tipo)).toMatchObject({ available: true, owner_user_id: menor });
  });

  it("(c) a escrita grava a posição do array recebido e a leitura devolve a mesma ordem", async () => {
    const org = tenants[0].org;
    const { menor, maior } = dupla(tenants[0]);
    const tipo = await servicoIndividual(org);
    await comJornada(org, menor, maior);

    // A ordem É o array: a segunda primeiro, a titular depois.
    await configurar(org, tipo, [menor, maior]);
    const linhas = await pool.query("select user_id, position from calendar_service_professionals where organization_id=$1 and event_type_id=$2 order by position", [org, tipo]);
    expect(linhas.rows.map((r) => [r.user_id, Number(r.position)])).toEqual([[menor, 0], [maior, 1]]);

    // A leitura devolve a ordem salva, não a de id; o wire continua array de UUIDs.
    const lido = await leitura(org, tipo);
    expect(lido.professionals).toEqual([menor, maior]);

    // Reordenar reescreve as posições e a leitura acompanha.
    await configurar(org, tipo, [maior, menor]);
    expect((await leitura(org, tipo)).professionals).toEqual([maior, menor]);
    const reordenado = await pool.query("select user_id, position from calendar_service_professionals where organization_id=$1 and event_type_id=$2 order by position", [org, tipo]);
    expect(reordenado.rows.map((r) => [r.user_id, Number(r.position)])).toEqual([[maior, 0], [menor, 1]]);
  });

  it("(d) a ordem é do serviço e da organização — não vaza para o outro tenant", async () => {
    const [a, b] = tenants;
    const duplaA = dupla(a), duplaB = dupla(b);
    const tipoA = await servicoIndividual(a.org);
    const tipoB = await servicoIndividual(b.org);
    await comJornada(a.org, duplaA.menor, duplaA.maior);
    await comJornada(b.org, duplaB.menor, duplaB.maior);

    // Cada tenant salva a ordem INVERSA do menor id, e nenhum dos dois enxerga a do outro.
    await configurar(a.org, tipoA, [duplaA.maior, duplaA.menor]);
    await configurar(b.org, tipoB, [duplaB.menor, duplaB.maior]);

    expect((await leitura(a.org, tipoA)).professionals).toEqual([duplaA.maior, duplaA.menor]);
    expect((await leitura(b.org, tipoB)).professionals).toEqual([duplaB.menor, duplaB.maior]);
    // A posição é a de CADA serviço, e a leitura de um tenant não alcança a linha do outro.
    const posicoesDe = async (org: string, tipo: string) => {
      const { rows } = await pool.query("select user_id, position from calendar_service_professionals where organization_id=$1 and event_type_id=$2 order by position", [org, tipo]);
      return rows.map((r) => [r.user_id, Number(r.position)]);
    };
    expect(await posicoesDe(a.org, tipoA)).toEqual([[duplaA.maior, 0], [duplaA.menor, 1]]);
    expect(await posicoesDe(b.org, tipoB)).toEqual([[duplaB.menor, 0], [duplaB.maior, 1]]);
    expect(await posicoesDe(a.org, tipoB)).toEqual([]);
    expect(await posicoesDe(b.org, tipoA)).toEqual([]);

    // As linhas de posição são do par (organização, serviço): nenhuma atravessa.
    const contagem = await pool.query("select organization_id, count(*)::int n from calendar_service_professionals where event_type_id in ($1,$2) group by organization_id order by organization_id", [tipoA, tipoB]);
    expect(contagem.rows).toHaveLength(2);
    expect(contagem.rows.every((r) => r.n === 2)).toBe(true);
    expect(contagem.rows.map((r) => r.organization_id).sort()).toEqual([a.org, b.org].sort());
  });
});
