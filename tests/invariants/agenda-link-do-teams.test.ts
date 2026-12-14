/**
 * O LINK DO TEAMS (#1754, migration 9632) — medido no Postgres.
 *
 * O gatilho do Meet zerava o estado do link de todo local que não fosse o Meet. O Teams guarda o
 * link nas mesmas colunas, então precisa sobreviver a uma atualização comum e continuar sendo
 * apagado quando o compromisso é cancelado ou muda de local. O Meet segue nascendo pendente.
 */
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_ORG, seedGov } from "./gov-helpers";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
const LINK = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc/0";

async function dentro<T>(f: (c: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role service_role");
    return await f(client);
  } finally {
    await client.query("rollback");
    client.release();
  }
}

async function marcar(c: pg.PoolClient, local: string) {
  const id = randomUUID();
  await c.query(
    `insert into calendar_appointments(id, organization_id, owner_user_id, title, starts_at, ends_at, status, location_kind)
     values ($1,$2,$3,'Reunião', now() + interval '2 days', now() + interval '2 days 1 hour','confirmed',$4)`,
    [id, GOV_ORG, GOV_AGENT_A, local],
  );
  return id;
}
const estado = async (c: pg.PoolClient, id: string) =>
  (await c.query("select meeting_state, meeting_url, location_kind from calendar_appointments where id=$1", [id])).rows[0];

beforeAll(() => seedGov());
afterAll(() => pool.end());

describe("local Microsoft Teams", () => {
  it("o compromisso é aceito e NÃO nasce pendente (o link nasce no Outlook)", async () => {
    await dentro(async (c) => {
      const id = await marcar(c, "microsoft_teams");
      expect(await estado(c, id)).toMatchObject({ location_kind: "microsoft_teams", meeting_state: "not_requested" });
    });
  });

  it("o link gravado sobrevive a uma atualização comum", async () => {
    await dentro(async (c) => {
      const id = await marcar(c, "microsoft_teams");
      await c.query("update calendar_appointments set meeting_state='ready', meeting_url=$2 where id=$1", [id, LINK]);
      await c.query("update calendar_appointments set title='Outro título' where id=$1", [id]);
      expect(await estado(c, id)).toMatchObject({ meeting_state: "ready", meeting_url: LINK });
    });
  });

  it("cancelar apaga o link", async () => {
    await dentro(async (c) => {
      const id = await marcar(c, "microsoft_teams");
      await c.query("update calendar_appointments set meeting_state='ready', meeting_url=$2 where id=$1", [id, LINK]);
      await c.query("update calendar_appointments set status='cancelled', cancelled_at=now() where id=$1", [id]);
      expect(await estado(c, id)).toMatchObject({ meeting_state: "cancelled", meeting_url: null });
    });
  });

  it("trocar para um local sem link apaga o link", async () => {
    await dentro(async (c) => {
      const id = await marcar(c, "microsoft_teams");
      await c.query("update calendar_appointments set meeting_state='ready', meeting_url=$2 where id=$1", [id, LINK]);
      await c.query("update calendar_appointments set location_kind='in_person' where id=$1", [id]);
      expect(await estado(c, id)).toMatchObject({ meeting_state: "cancelled", meeting_url: null });
    });
  });

  it("o Meet continua nascendo pendente", async () => {
    await dentro(async (c) => {
      const id = await marcar(c, "google_meet");
      expect((await estado(c, id)).meeting_state).toBe("pending");
    });
  });

  it("o tipo de atendimento aceita o local novo e recusa um inventado", async () => {
    await dentro(async (c) => {
      const novo = (local: string) =>
        c.query(
          `insert into calendar_event_types(organization_id, name, slug, category, duration_minutes, location_kind)
           values ($1,'Teams',$2,'reuniao',30,$3)`,
          [GOV_ORG, `teams-${randomUUID()}`, local],
        );
      await expect(novo("microsoft_teams")).resolves.toBeDefined();
      await c.query("savepoint s");
      await expect(novo("zoom")).rejects.toThrow(/location_kind_check/);
    });
  });
});
