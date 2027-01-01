import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * `fn_mesclar_contatos` recusa juntar a ficha de um grupo do WhatsApp com a de uma
 * pessoa (#7271, migration 9828), nos dois sentidos e sem gravar nada.
 *
 * Dois controles: pessoa com pessoa continua juntando, e a definição ANTERIOR da
 * função (9747), posta de volta numa transação desfeita no fim, aceita a mesma
 * junção. É o segundo que prova que a recusa vem da 9828.
 *
 * Comando:
 *     pnpm test:db tests/invariants/fusao-recusa-grupo-com-pessoa.test.ts
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG = "98280000-0000-4000-8000-000000000001";
const SESSAO = "98280000-0000-4000-8000-000000000002";

let seq = 0;
async function ficha(kind: "person" | "whatsapp_group"): Promise<string> {
  seq += 1;
  const id = `98280000-1111-4000-8000-${String(seq).padStart(12, "0")}`;
  const grupo = kind === "whatsapp_group";
  await pool.query(
    `insert into contacts (id, organization_id, name, kind, phone_number, source_metadata)
     values ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      id,
      ORG,
      `Ficha ${seq}`,
      kind,
      grupo ? null : `+55119${String(82800000 + seq)}`,
      JSON.stringify(grupo ? { group_chat_id: `98280${seq}@g.us` } : {}),
    ],
  );
  await pool.query(
    `insert into conversations (organization_id, contact_id, channel_session_id, channel, status, is_group, group_chat_id)
     values ($1, $2, $3, 'whatsapp', 'open', $4, $5)`,
    [ORG, id, SESSAO, grupo, grupo ? `98280${seq}@g.us` : null],
  );
  return id;
}

const mesclar = (principal: string, secundarios: string[]) =>
  pool.query("select public.fn_mesclar_contatos($1, $2, $3)", [ORG, principal, secundarios]);

/** O que a junção mexeria: a lápide de cada ficha e a dona de cada conversa. */
async function estado(ids: string[]) {
  const { rows } = await pool.query(
    `select c.id, c.is_merged_into,
            (select count(*)::int from conversations v where v.contact_id = c.id) as conversas
       from contacts c where c.id = any($1::uuid[]) order by c.id`,
    [ids],
  );
  return rows;
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'org-9828-grupo-com-pessoa', 'Grupo LTDA', 'Grupo') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, display_name, webhook_secret_encrypted)
     values ($1, $2, 'sessao-9828', 'Número 9828', '\\x00') on conflict (id) do nothing`,
    [SESSAO, ORG],
  );
});

afterAll(async () => {
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("juntar a ficha de um grupo com a de uma pessoa", () => {
  it.each([
    ["o grupo como principal", "whatsapp_group", "person"],
    ["o grupo como absorvido", "person", "whatsapp_group"],
  ] as const)("%s: recusa, e nada muda", async (_caso, principal, secundario) => {
    const fica = await ficha(principal);
    const sai = await ficha(secundario);
    const antes = await estado([fica, sai]);

    await expect(mesclar(fica, [sai])).rejects.toMatchObject({
      code: "22023",
      message: "grupo_com_pessoa",
    });

    expect(await estado([fica, sai])).toEqual(antes);
    expect(antes.map((f) => f.conversas)).toEqual([1, 1]);
  });

  it("um grupo no meio de várias pessoas recusa a seleção inteira", async () => {
    const ids = [await ficha("person"), await ficha("person"), await ficha("whatsapp_group")];
    const antes = await estado(ids);

    await expect(mesclar(ids[0]!, ids.slice(1))).rejects.toMatchObject({ message: "grupo_com_pessoa" });

    expect(await estado(ids)).toEqual(antes);
  });

  it("controle: pessoa com pessoa continua juntando", async () => {
    const fica = await ficha("person");
    const sai = await ficha("person");

    await mesclar(fica, [sai]);

    const [, absorvida] = await estado([fica, sai]);
    expect(absorvida.is_merged_into).toBe(fica);
  });

  it("controle: a definição anterior da função (9747) aceitava a junção", async () => {
    const grupo = await ficha("whatsapp_group");
    const pessoa = await ficha("person");
    const anterior = readFileSync(
      join(process.cwd(), "supabase/migrations/20261217174734_9747_fusao_leva_recusa_e_trava.sql"),
      "utf8",
    );

    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(anterior);
      await c.query("select public.fn_mesclar_contatos($1, $2, $3)", [ORG, pessoa, [grupo]]);
      const { rows } = await c.query("select is_merged_into from contacts where id = $1", [grupo]);
      expect(rows[0].is_merged_into).toBe(pessoa);
    } finally {
      await c.query("rollback");
      c.release();
    }

    // Desfeita a transação, vale de novo a definição em vigor.
    await expect(mesclar(pessoa, [grupo])).rejects.toMatchObject({ message: "grupo_com_pessoa" });
  });
});
