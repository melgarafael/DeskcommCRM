import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A JORNADA ATÉ 23:59 COBRE O DIA ATÉ A MEIA-NOITE, TAMBÉM NO BANCO (#6584).
 *
 * `fn_calendar_service_person_available` é a conferência que o banco faz antes
 * de aceitar um horário de serviço. Ela tem de ler o fim de janela pela MESMA
 * regra do TS (`minutoDoFimDaJanela`, lib/routing/eligibility.ts): `23:59` e
 * `24:00` valem 1440. Se divergirem, a agenda oferece o horário que termina à
 * meia-noite (TS) e o banco o recusa.
 *
 * Jornada em UTC para o instante ser o que o caso diz, sem conta de fuso.
 */
const pool = new pg.Pool({
  connectionString:
    process.env.TEST_DATABASE_URL ??
    `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
});

const org = randomUUID();
const pessoa = randomUUID();
// Segunda-feira, 2027-01-04 (dow 1).
const SEG = "2027-01-04";

async function jornada(windows: Array<{ dow: number; start: string; end: string }>) {
  await pool.query(
    "insert into attendant_availability(organization_id,user_id,is_available,schedule) values($1,$2,true,$3) on conflict(organization_id,user_id) do update set is_available=true,schedule=excluded.schedule",
    [org, pessoa, { timezone: "UTC", windows }],
  );
}
async function cabe(inicio: string, fim: string): Promise<boolean> {
  const { rows } = await pool.query<{ ok: boolean }>(
    "select public.fn_calendar_service_person_available($1,$2,$3::timestamptz,$4::timestamptz) as ok",
    [org, pessoa, inicio, fim],
  );
  return rows[0]?.ok === true;
}

beforeAll(async () => {
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$2,'Fim do dia','Fim do dia') on conflict do nothing",
    [org, `fim-do-dia-${org.slice(0, 8)}`],
  );
  await pool.query("insert into auth.users(id,email) values($1,$2) on conflict (id) do nothing", [
    pessoa,
    `${pessoa}@fim-do-dia.test`,
  ]);
  await pool.query(
    "insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,'agent',now()) on conflict do nothing",
    [org, pessoa],
  );
});

afterAll(() => pool.end());

describe("fn_calendar_service_person_available: o fim do dia (#6584)", () => {
  for (const fim of ["23:59", "24:00"]) {
    it(`janela 22:00–${fim}: o horário 23:00–24:00 cabe`, async () => {
      await jornada([{ dow: 1, start: "22:00", end: fim }]);
      // 23:00 → meia-noite: o fim cai no dia seguinte, e a função o lê como 1440.
      expect(await cabe(`${SEG}T23:00:00Z`, "2027-01-05T00:00:00Z")).toBe(true);
    });
  }

  it("os outros fins seguem exclusivos: 22:00–23:58 não comporta 23:00–24:00", async () => {
    await jornada([{ dow: 1, start: "22:00", end: "23:58" }]);
    expect(await cabe(`${SEG}T23:00:00Z`, "2027-01-05T00:00:00Z")).toBe(false);
    expect(await cabe(`${SEG}T22:00:00Z`, `${SEG}T23:00:00Z`)).toBe(true);
  });
});
