/**
 * O COMPROMISSO NO OUTLOOK (#1754, migration 9518) — medido no Postgres.
 *
 * 1. O vínculo é lido pelo membro da própria organização e escrito só pelo servidor.
 * 2. A fila só entrega o que foi marcado depois da escolha, e nunca com destino no Google.
 * 3. A mudança vinda do Outlook passa pelo núcleo e não sobrepõe outro compromisso.
 * 4. O evento criado pelo CRM não entra de novo como ocupação.
 */
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_ORG, seedGov } from "./gov-helpers";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});

const MICROSOFT = randomUUID();
const AGENDA = randomUUID();
const OUTRA_ORG = randomUUID();
const SERVICO = { role: "service_role" };

async function como<T>(papel: string, claims: Record<string, unknown>, f: (c: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(`set local role ${papel}`);
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    return await f(client);
  } finally {
    await client.query("rollback");
    client.release();
  }
}

const escolher = (c: pg.PoolClient, agenda: string | null) =>
  c.query("select public.fn_microsoft_set_destination($1,$2,$3)", [GOV_ORG, GOV_AGENT_A, agenda]);

async function marcar(c: pg.PoolClient, inicio: string) {
  const id = randomUUID();
  await c.query(
    `insert into calendar_appointments(id, organization_id, owner_user_id, title, starts_at, ends_at, status)
     values ($1,$2,$3,'Reunião',$4::timestamptz,$4::timestamptz + interval '1 hour','confirmed')`,
    [id, GOV_ORG, GOV_AGENT_A, inicio],
  );
  return id;
}

const fila = async (c: pg.PoolClient) =>
  (await c.query("select appointment_id from calendar_outlook_push_queue where organization_id=$1", [GOV_ORG])).rows.map(
    (l) => l.appointment_id as string,
  );

const vincular = (c: pg.PoolClient, compromisso: string, ical: string) =>
  c.query(
    `insert into calendar_appointment_outlook(organization_id, appointment_id, connection_id, external_calendar_id, event_id, ical_uid, state)
     values ($1,$2,$3,'principal','ev',$4,'synced')`,
    [GOV_ORG, compromisso, MICROSOFT, ical],
  );

const aplicar = async (c: pg.PoolClient, id: string, cancelar: boolean, inicio: string) => {
  const rev = await c.query("select revision from calendar_appointments where id=$1", [id]);
  const r = await c.query(
    "select public.fn_microsoft_appointment_apply($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + interval '1 hour') as r",
    [GOV_ORG, id, rev.rows[0].revision, cancelar, inicio],
  );
  return r.rows[0].r as Record<string, boolean>;
};

beforeAll(async () => {
  seedGov();
  await pool.query(
    `insert into calendar_connections(id, organization_id, user_id, provider, account_email, status, scopes)
     values ($1,$2,$3,'microsoft_calendar','dono@invariant.test','healthy',array['Calendars.ReadWrite'])`,
    [MICROSOFT, GOV_ORG, GOV_AGENT_A],
  );
  await pool.query(
    `insert into calendar_connection_calendars(id, organization_id, connection_id, external_calendar_id, name, counts_for_conflicts, access_role, outlook_editable)
     values ($1,$2,$3,'principal','Principal',true,'reader',true)`,
    [AGENDA, GOV_ORG, MICROSOFT],
  );
});

afterAll(() => pool.end());

describe("quem alcança o vínculo e as funções", () => {
  it.each(["anon", "authenticated"])("%s não executa as funções nem lê a fila", async (papel) => {
    for (const consulta of [
      `select public.fn_microsoft_set_destination('${GOV_ORG}','${GOV_AGENT_A}',null)`,
      `select public.fn_microsoft_appointment_apply('${GOV_ORG}','${randomUUID()}',1,true,now(),now())`,
      "select * from public.calendar_outlook_push_queue",
    ]) {
      await expect(como(papel, { role: papel, sub: GOV_AGENT_A }, (c) => c.query(consulta))).rejects.toMatchObject({
        code: "42501",
      });
    }
  });

  it("o membro lê o vínculo da própria organização, não escreve; outra pessoa de fora não vê", async () => {
    await como("postgres", SERVICO, async (c) => {
      const id = await marcar(c, "2030-05-01T10:00:00Z");
      await vincular(c, id, "ical-rls");
      await c.query("set local role authenticated");
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ role: "authenticated", sub: GOV_AGENT_A }),
      ]);
      expect((await c.query("select 1 from calendar_appointment_outlook where appointment_id=$1", [id])).rowCount).toBe(1);
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ role: "authenticated", sub: OUTRA_ORG }),
      ]);
      expect((await c.query("select 1 from calendar_appointment_outlook where appointment_id=$1", [id])).rowCount).toBe(0);
      await expect(c.query("update calendar_appointment_outlook set state='removed'")).rejects.toMatchObject({
        code: "42501",
      });
    });
  });
});

describe("a fila da ida", () => {
  it("só o que foi marcado depois da escolha, e nada sem escolha", async () => {
    await como("postgres", SERVICO, async (c) => {
      const antigo = await marcar(c, "2030-05-02T10:00:00Z");
      expect(await fila(c)).toEqual([]);
      await escolher(c, AGENDA);
      // `now()` é o mesmo na transação: o antigo recua no relógio para valer como anterior.
      await c.query("update calendar_connection_calendars set outlook_destination_since=now() + interval '1 second' where id=$1", [AGENDA]);
      expect(await fila(c)).not.toContain(antigo);
      await c.query("update calendar_connection_calendars set outlook_destination_since=now() where id=$1", [AGENDA]);
      expect(await fila(c)).toContain(antigo);
      await escolher(c, null);
      expect(await fila(c)).toEqual([]);
    });
  });

  it("com destino no Google a escolha é recusada", async () => {
    await expect(
      como("postgres", SERVICO, async (c) => {
        const google = randomUUID();
        await c.query(
          `insert into calendar_connections(id, organization_id, user_id, provider, account_email, status)
           values ($1,$2,$3,'google_calendar','g@invariant.test','healthy')`,
          [google, GOV_ORG, GOV_AGENT_A],
        );
        await c.query(
          `insert into calendar_connection_calendars(organization_id, connection_id, external_calendar_id, name, is_destination, access_role)
           values ($1,$2,'g','G',true,'owner')`,
          [GOV_ORG, google],
        );
        await escolher(c, AGENDA);
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining("microsoft_google_destination_exists") });
  });
});

describe("a volta do Outlook", () => {
  it("remarca e depois cancela pelo núcleo", async () => {
    await como("postgres", SERVICO, async (c) => {
      const id = await marcar(c, "2030-05-03T10:00:00Z");
      await vincular(c, id, "ical-volta");
      expect(await aplicar(c, id, false, "2030-05-03T15:00:00Z")).toEqual({ applied: true });
      expect(await aplicar(c, id, true, "2030-05-03T15:00:00Z")).toEqual({ applied: true });
      const r = await c.query("select status, starts_at, cancellation_reason from calendar_appointments where id=$1", [id]);
      expect(r.rows[0]).toMatchObject({ status: "cancelled", cancellation_reason: "Cancelado no Outlook" });
      expect(new Date(r.rows[0].starts_at).toISOString()).toBe("2030-05-03T15:00:00.000Z");
    });
  });

  it("não passa por cima de outro compromisso", async () => {
    await como("postgres", SERVICO, async (c) => {
      const id = await marcar(c, "2030-05-04T10:00:00Z");
      await marcar(c, "2030-05-04T15:00:00Z");
      await vincular(c, id, "ical-choque");
      expect(await aplicar(c, id, false, "2030-05-04T15:30:00Z")).toEqual({ overlap: true });
    });
  });

  it("sem vínculo, a função recusa", async () => {
    await expect(
      como("postgres", SERVICO, async (c) => aplicar(c, await marcar(c, "2030-05-05T10:00:00Z"), true, "2030-05-05T10:00:00Z")),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("o evento criado pelo CRM não ocupa duas vezes", () => {
  it("fica fora do espelho; o evento alheio entra", async () => {
    await como("postgres", SERVICO, async (c) => {
      await vincular(c, await marcar(c, "2030-05-06T10:00:00Z"), "ical-nosso");
      const item = (id: string, ical: string) => ({
        external_event_id: id,
        starts_at: "2030-05-06T10:00:00Z",
        ends_at: "2030-05-06T11:00:00Z",
        is_all_day: false,
        status: "confirmed",
        transparency: "opaque",
        ical_uid: ical,
      });
      const r = await c.query("select public.fn_microsoft_calendar_save($1,$2,$3::jsonb,$4,$5) as total", [
        GOV_ORG,
        AGENDA,
        JSON.stringify([item("a", "ical-nosso"), item("b", "ical-alheio")]),
        "2030-05-01T00:00:00Z",
        "2030-06-01T00:00:00Z",
      ]);
      expect(r.rows[0].total).toBe(1);
    });
  });
});
