/**
 * MOTIVO DE ENCERRAMENTO (migration 9591) — o que o banco garante sozinho:
 *
 *   - outra organização não vê o catálogo nem os registros;
 *   - `authenticated` não escreve em nenhuma das duas tabelas (só o servidor);
 *   - motivo usado não se apaga (FK sem cascata), e o nome é único por organização;
 *   - um registro por episódio: a mesma (organização, conversa, revisão) não duplica.
 */
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  GOV_AGENT_A as atendente,
  GOV_CONV_UNASSIGNED as conversa,
  GOV_ORG as org,
  seedGov,
} from "./gov-helpers";

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 3,
});
const OUTRA_ORG = "dddddddd-0000-4000-8000-000000009591";
const ESTRANHO = "dddddddd-1111-4000-8000-000000009591";
const MOTIVO = "cccccccc-9591-4000-8000-000000000001";

async function como(user: string, text: string, args: unknown[] = []) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: user, aal: "aal1" }),
    ]);
    const r = await c.query(text, args);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  seedGov();
  await pool.query(
    `insert into public.organizations (id, name, slug) values ($1, 'Outra 9591', 'outra-9591') on conflict do nothing`,
    [OUTRA_ORG],
  );
  await pool.query(
    `insert into auth.users (id, email) values ($1, 'estranho9591@invariant.test') on conflict do nothing`,
    [ESTRANHO],
  );
  await pool.query(
    `insert into public.user_organizations (organization_id, user_id, role) values ($1,$2,'admin') on conflict do nothing`,
    [OUTRA_ORG, ESTRANHO],
  );
  await pool.query(
    `insert into public.conversation_close_reasons (id, organization_id, name) values ($1,$2,'Venda concluída') on conflict do nothing`,
    [MOTIVO, org],
  );
  await pool.query(
    `insert into public.conversation_close_records (organization_id, conversation_id, service_revision, reason_id)
     values ($1,$2,1,$3) on conflict do nothing`,
    [org, conversa, MOTIVO],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("motivo de encerramento (migration 9591)", () => {
  it("membro da organização vê o catálogo; outra organização não vê nada", async () => {
    expect((await como(atendente, "select id from public.conversation_close_reasons")).rowCount).toBeGreaterThan(0);
    expect((await como(ESTRANHO, "select id from public.conversation_close_reasons")).rowCount).toBe(0);
    expect((await como(ESTRANHO, "select 1 from public.conversation_close_records")).rowCount).toBe(0);
  });

  it("authenticated não escreve no catálogo nem nos registros", async () => {
    await expect(
      como(atendente, "insert into public.conversation_close_reasons (organization_id, name) values ($1,'Forjado')", [org]),
    ).rejects.toThrow();
    await expect(
      como(
        atendente,
        "insert into public.conversation_close_records (organization_id, conversation_id, service_revision, reason_id) values ($1,$2,99,$3)",
        [org, conversa, MOTIVO],
      ),
    ).rejects.toThrow();
  });

  it("nome único por organização, ignorando caixa e espaços", async () => {
    await expect(
      pool.query("insert into public.conversation_close_reasons (organization_id, name) values ($1,' venda CONCLUÍDA ')", [org]),
    ).rejects.toThrow();
  });

  it("motivo já usado não se apaga (FK sem cascata)", async () => {
    await expect(
      pool.query("delete from public.conversation_close_reasons where id=$1", [MOTIVO]),
    ).rejects.toThrow();
  });

  it("um registro por episódio", async () => {
    await expect(
      pool.query(
        "insert into public.conversation_close_records (organization_id, conversation_id, service_revision, reason_id) values ($1,$2,1,$3)",
        [org, conversa, MOTIVO],
      ),
    ).rejects.toThrow();
  });
});
