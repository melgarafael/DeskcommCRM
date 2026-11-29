/**
 * AUSÊNCIA COM MOTIVO DO ATENDENTE (migration 9590) — a coerência com o plantão
 * mora no BANCO, num gatilho BEFORE, e é isto que este teste prende:
 *
 *   - gravar motivo DESLIGA o plantão (ausente não recebe conversa);
 *   - ligar o plantão APAGA o motivo (quem volta não limpa nada);
 *   - trocar só o motivo não reinicia o relógio da ausência;
 *   - mexer em outro campo (capacidade) não encerra a ausência;
 *   - motivo vazio ou acima de 80 caracteres é recusado pelo CHECK;
 *   - a escrita passa pela RLS de sempre: o atendente grava a própria linha.
 */
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { GOV_AGENT_A as atendente, GOV_ORG as org, seedGov } from "./gov-helpers";

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 3,
});

async function comoAtendente(text: string, args: unknown[] = []) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: atendente, aal: "aal1" }),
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

async function linha() {
  const r = await pool.query(
    "select is_available, pause_reason, paused_at from public.attendant_availability where organization_id=$1 and user_id=$2",
    [org, atendente],
  );
  return r.rows[0] as { is_available: boolean; pause_reason: string | null; paused_at: Date | null };
}

beforeAll(() => {
  seedGov();
});

beforeEach(async () => {
  await pool.query("delete from public.attendant_availability where organization_id=$1 and user_id=$2", [
    org,
    atendente,
  ]);
  await pool.query(
    "insert into public.attendant_availability (organization_id, user_id, is_available) values ($1,$2,true)",
    [org, atendente],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("ausência do atendente (migration 9590)", () => {
  it("gravar motivo desliga o plantão e carimba o início", async () => {
    await comoAtendente(
      "update public.attendant_availability set pause_reason=' Almoço ' where organization_id=$1 and user_id=$2",
      [org, atendente],
    );
    const l = await linha();
    expect(l.is_available).toBe(false);
    expect(l.pause_reason).toBe("Almoço");
    expect(l.paused_at).not.toBeNull();
  });

  it("ligar o plantão apaga o motivo", async () => {
    await comoAtendente(
      "update public.attendant_availability set pause_reason='Almoço' where organization_id=$1 and user_id=$2",
      [org, atendente],
    );
    await comoAtendente(
      "update public.attendant_availability set is_available=true where organization_id=$1 and user_id=$2",
      [org, atendente],
    );
    const l = await linha();
    expect(l.is_available).toBe(true);
    expect(l.pause_reason).toBeNull();
    expect(l.paused_at).toBeNull();
  });

  it("trocar só o motivo mantém o relógio; mudar a capacidade não encerra a ausência", async () => {
    await comoAtendente(
      "update public.attendant_availability set pause_reason='Almoço' where organization_id=$1 and user_id=$2",
      [org, atendente],
    );
    const antes = (await linha()).paused_at;
    await comoAtendente(
      "update public.attendant_availability set pause_reason='Reunião' where organization_id=$1 and user_id=$2",
      [org, atendente],
    );
    await comoAtendente(
      "update public.attendant_availability set capacity=7 where organization_id=$1 and user_id=$2",
      [org, atendente],
    );
    const l = await linha();
    expect(l.pause_reason).toBe("Reunião");
    expect(l.is_available).toBe(false);
    expect(l.paused_at?.getTime()).toBe(antes?.getTime());
  });

  it("upsert como a rota faz (sem is_available no corpo) também fica ausente", async () => {
    await comoAtendente(
      `insert into public.attendant_availability (organization_id, user_id, pause_reason)
       values ($1,$2,'Intervalo')
       on conflict (organization_id, user_id) do update set pause_reason = excluded.pause_reason`,
      [org, atendente],
    );
    const l = await linha();
    expect(l.is_available).toBe(false);
    expect(l.pause_reason).toBe("Intervalo");
  });

  it("recusa motivo vazio e motivo acima de 80 caracteres", async () => {
    for (const motivo of ["   ", "x".repeat(81)]) {
      await expect(
        comoAtendente(
          "update public.attendant_availability set pause_reason=$3 where organization_id=$1 and user_id=$2",
          [org, atendente, motivo],
        ),
      ).rejects.toThrow();
    }
  });

  it("a função do gatilho não é executável por anon nem authenticated", async () => {
    const r = await pool.query(
      `select has_function_privilege('anon', 'public.fn_attendant_availability_pause_coherence()', 'execute') as anon,
              has_function_privilege('authenticated', 'public.fn_attendant_availability_pause_coherence()', 'execute') as auth`,
    );
    expect(r.rows[0]).toEqual({ anon: false, auth: false });
  });
});
