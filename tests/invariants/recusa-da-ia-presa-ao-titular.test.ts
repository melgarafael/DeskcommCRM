import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * A RECUSA DO ATENDIMENTO POR IA FICA PRESA AO TITULAR, E NÃO SÓ À FICHA (migration 9844).
 *
 * Contra Postgres real. Cada tentativa roda numa transação própria e termina em
 * `rollback`: a sessão é `set local role authenticated` com o `sub` do usuário em
 * `request.jwt.claims` (o que o PostgREST faz com o JWT do navegador), e o
 * servidor é `service_role`.
 *
 * O "não pode" vem primeiro: atendente, gerente e administrador não tiram a
 * recusa, não trocam o número dela, não soltam a trava, não apagam a ficha e
 * não trocam o telefone nem o WhatsApp dela; o servidor sem a chave da
 * confirmação também não. O `viewer` é controle (a RLS já o barra, com 0 linhas).
 * Depois, o que tem de seguir funcionando: anonimização, PARAR e "voltar a
 * receber", a ingestão completando o número, e a ficha nova com o mesmo número
 * ou o mesmo `lid` nascendo recusada.
 *
 * Comando:
 *     pnpm test:db tests/invariants/recusa-da-ia-presa-ao-titular.test.ts
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`, max: 3 });

const ORG = "98440000-0000-4000-8000-0000000000f1";
const ORG_DESCARTAVEL = "98440000-0000-4000-8000-0000000000f2";
const VIEWER = "98440000-0000-4000-8000-0000000000a1";
const AGENT = "98440000-0000-4000-8000-0000000000a2";
const MANAGER = "98440000-0000-4000-8000-0000000000a3";
const ADMIN = "98440000-0000-4000-8000-0000000000a4";
const EQUIPE = { agent: AGENT, manager: MANAGER, admin: ADMIN } as const;

const RECUSA = { granted: false, declined_at: "2026-12-17T12:00:00.000Z", source: "formulario:x" };
const CONCESSAO = { granted: true, granted_at: "2026-12-29T00:00:00.000Z" };

type Resultado = { linhas: number; codigo?: undefined } | { linhas?: undefined; codigo: string };

async function emTransacao(
  preparo: (c: pg.PoolClient) => Promise<void>,
  sql: string,
  args: unknown[],
): Promise<Resultado> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await preparo(c);
    const r = await c.query(sql, args);
    return { linhas: r.rowCount ?? 0 };
  } catch (e) {
    return { codigo: (e as { code?: string }).code ?? "?" };
  } finally {
    await c.query("rollback");
    c.release();
  }
}

/** Como o navegador grava pelo PostgREST: papel `authenticated`, JWT do usuário. */
function comoSessao(usuario: string, sql: string, args: unknown[] = []) {
  return emTransacao(
    async (c) => {
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: usuario, role: "authenticated", aal: "aal1" }),
      ]);
      await c.query("set local role authenticated");
    },
    sql,
    args,
  );
}

/** Como o servidor grava (rotas com a service key, workers). */
function comoServidor(sql: string, args: unknown[] = [], chaveDaConfirmacao = false) {
  return emTransacao(
    async (c) => {
      await c.query("set local role service_role");
      if (chaveDaConfirmacao) await c.query("select set_config('deskcomm.reconsentimento_do_titular', 'on', true)");
    },
    sql,
    args,
  );
}

let seq = 0;
function numero(): string {
  seq += 1;
  return `+55119${String(84400000 + seq)}`;
}

/** Ficha com a recusa gravada como o formulário a grava, e a trava ligada. */
async function fichaQueRecusou(opcoes: { telefone?: string | null; lid?: string } = {}): Promise<string> {
  const telefone = opcoes.telefone === undefined ? numero() : opcoes.telefone;
  const meta = opcoes.lid ? { waha_lid: opcoes.lid } : {};
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, name, source, phone_number, source_metadata, force_human, consent)
     values ($1, 'Quem recusou', 'manual', $2, $3::jsonb, true, jsonb_build_object('automated_service', $4::jsonb))
     returning id`,
    [ORG, telefone, JSON.stringify(meta), JSON.stringify(RECUSA)],
  );
  return rows[0]!.id;
}

async function fichaSemRecusa(telefone = numero()): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, name, source, phone_number) values ($1, 'Sem recusa', 'manual', $2) returning id`,
    [ORG, telefone],
  );
  return rows[0]!.id;
}

interface Retrato {
  recusa: unknown;
  force_human: boolean;
  phone_number: string | null;
  existe: boolean;
}

async function retrato(id: string): Promise<Retrato> {
  const { rows } = await pool.query<Retrato>(
    `select consent -> 'automated_service' as recusa, force_human, phone_number, true as existe from contacts where id = $1`,
    [id],
  );
  return rows[0] ?? { recusa: null, force_human: false, phone_number: null, existe: false };
}

async function recusou(id: string): Promise<boolean> {
  const { rows } = await pool.query<{ r: boolean }>(
    "select public.fn_recusou_atendimento_automatizado(consent) as r from contacts where id = $1",
    [id],
  );
  return rows[0]!.r;
}

const NEGADO = { codigo: "42501" };

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values
       ($1, 'org-9844-recusa', 'Recusa Presa LTDA', 'Recusa Presa'),
       ($2, 'org-9844-descartavel', 'Descartável LTDA', 'Descartável')
     on conflict (id) do nothing`,
    [ORG, ORG_DESCARTAVEL],
  );
  for (const [id, papel] of [
    [VIEWER, "viewer"],
    [AGENT, "agent"],
    [MANAGER, "manager"],
    [ADMIN, "admin"],
  ] as const) {
    await pool.query("insert into auth.users (id, email) values ($1, $2) on conflict (id) do nothing", [
      id,
      `qa-9844-${papel}@invariant.test`,
    ]);
    await pool.query(
      `insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, $3, now())
       on conflict do nothing`,
      [id, ORG, papel],
    );
  }
});

afterAll(async () => {
  // A exclusão da organização apaga as fichas em cascata, as que recusaram inclusive.
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("a equipe não desfaz a recusa (o 'não pode')", () => {
  for (const [papel, usuario] of Object.entries(EQUIPE)) {
    it(`${papel}: trocar a recusa pela concessão e soltar a trava é recusado, e a ficha fica como estava`, async () => {
      const id = await fichaQueRecusou();
      const antes = await retrato(id);
      const r = await comoSessao(
        usuario,
        "update contacts set consent = jsonb_set(consent, '{automated_service}', $2::jsonb), force_human = false where id = $1",
        [id, JSON.stringify(CONCESSAO)],
      );
      expect(r).toEqual(NEGADO);
      expect(await retrato(id)).toEqual(antes);
    });

    it(`${papel}: apagar a finalidade da recusa é recusado`, async () => {
      const id = await fichaQueRecusou();
      const r = await comoSessao(
        usuario,
        "update contacts set consent = consent - 'automated_service', force_human = false where id = $1",
        [id],
      );
      expect(r).toEqual(NEGADO);
      expect(await recusou(id)).toBe(true);
    });

    it(`${papel}: apagar a ficha que recusou é recusado`, async () => {
      const id = await fichaQueRecusou();
      expect(await comoSessao(usuario, "delete from contacts where id = $1", [id])).toEqual(NEGADO);
      expect((await retrato(id)).existe).toBe(true);
    });
  }

  it("viewer (controle): a RLS já o barra, sem erro e sem linha", async () => {
    const id = await fichaQueRecusou();
    const r = await comoSessao(
      VIEWER,
      "update contacts set consent = consent - 'automated_service', force_human = false where id = $1",
      [id],
    );
    expect(r).toEqual({ linhas: 0 });
    expect(await recusou(id)).toBe(true);
  });

  it("controle: a mesma escrita numa ficha SEM recusa passa", async () => {
    const id = await fichaSemRecusa();
    const r = await comoSessao(
      AGENT,
      "update contacts set consent = jsonb_set(consent, '{automated_service}', $2::jsonb), force_human = false where id = $1",
      [id, JSON.stringify(CONCESSAO)],
    );
    expect(r).toEqual({ linhas: 1 });
    expect(await comoSessao(AGENT, "delete from contacts where id = $1", [id])).toEqual({ linhas: 1 });
  });

  it("só soltar a trava é recusado", async () => {
    const id = await fichaQueRecusou();
    expect(await comoSessao(AGENT, "update contacts set force_human = false where id = $1", [id])).toEqual(NEGADO);
    expect((await retrato(id)).force_human).toBe(true);
  });

  it("o número gravado na recusa não muda", async () => {
    const id = await fichaQueRecusou();
    const r = await comoSessao(
      ADMIN,
      "update contacts set consent = jsonb_set(consent, '{automated_service,declined_phone}', '\"+5511900000000\"') where id = $1",
      [id],
    );
    expect(r).toEqual(NEGADO);
    expect(await comoServidor(
      "update contacts set consent = jsonb_set(consent, '{automated_service,declined_phone}', '\"+5511900000000\"') where id = $1",
      [id],
    )).toEqual(NEGADO);
  });

  it("o servidor sem a chave da confirmação também não tira a recusa nem solta a trava", async () => {
    const id = await fichaQueRecusou();
    expect(
      await comoServidor("update contacts set consent = consent - 'automated_service' where id = $1", [id]),
    ).toEqual(NEGADO);
    expect(await comoServidor("update contacts set force_human = false where id = $1", [id])).toEqual(NEGADO);
    expect(await comoServidor("delete from contacts where id = $1", [id])).toEqual(NEGADO);
    expect(
      await comoServidor("select public.fn_apagar_contato_com_historico($1, $2)", [id, ORG]),
    ).toEqual(NEGADO);
    expect((await retrato(id)).existe).toBe(true);
  });

  it("a chave da confirmação vale fora da sessão, e a sessão não a usa", async () => {
    const id = await fichaQueRecusou();
    expect(
      await comoServidor(
        "update contacts set consent = jsonb_set(consent, '{automated_service}', $2::jsonb) where id = $1",
        [id, JSON.stringify(CONCESSAO)],
        true,
      ),
    ).toEqual({ linhas: 1 });
    const r = await emTransacao(
      async (c) => {
        await c.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: ADMIN, role: "authenticated", aal: "aal1" }),
        ]);
        await c.query("select set_config('deskcomm.reconsentimento_do_titular', 'on', true)");
        await c.query("set local role authenticated");
      },
      "update contacts set consent = jsonb_set(consent, '{automated_service}', $2::jsonb) where id = $1",
      [id, JSON.stringify(CONCESSAO)],
    );
    expect(r).toEqual(NEGADO);
  });
});

describe("o telefone e o WhatsApp de quem recusou não mudam pela tela", () => {
  it("trocar o telefone, apagá-lo ou tirar o lid é recusado", async () => {
    const id = await fichaQueRecusou({ lid: "984400000001" });
    for (const sql of [
      "update contacts set phone_number = '+5511900000000' where id = $1",
      "update contacts set phone_number = null where id = $1",
      "update contacts set source_metadata = source_metadata - 'waha_lid' where id = $1",
      "update contacts set source_metadata = jsonb_set(source_metadata, '{waha_lid}', '\"984400000999\"') where id = $1",
    ]) {
      expect(await comoSessao(AGENT, sql, [id]), sql).toEqual(NEGADO);
    }
  });

  it("controle: editar o resto da ficha, e a grafia do mesmo número, passa", async () => {
    const id = await fichaQueRecusou({ telefone: "+551184400777" });
    expect(await comoSessao(AGENT, "update contacts set name = 'Nome novo' where id = $1", [id])).toEqual({
      linhas: 1,
    });
    expect(
      await comoSessao(AGENT, "update contacts set phone_number = '+5511984400777' where id = $1", [id]),
    ).toEqual({ linhas: 1 });
  });

  it("a ingestão (servidor) completa o número vazio e a forma com o nono dígito", async () => {
    const semTelefone = await fichaQueRecusou({ telefone: null, lid: "984400000002" });
    const r1 = await comoServidor(
      "select public.fn_upsert_wa_contact($1, 'c', '+5511984400888', '984400000002@lid', null, null) as id",
      [ORG],
    );
    expect(r1).toEqual({ linhas: 1 });
    const { rows } = await pool.query<{ id: string }>(
      "select public.fn_upsert_wa_contact($1, 'c', '+5511984400888', '984400000002@lid', null, null) as id",
      [ORG],
    );
    expect(rows[0]!.id).toBe(semTelefone);
    expect((await retrato(semTelefone)).phone_number).toBe("+5511984400888");

    const antiga = await fichaQueRecusou({ telefone: "+551184400999" });
    const { rows: r2 } = await pool.query<{ id: string }>(
      "select public.fn_upsert_wa_contact($1, 'c', '551184400999', null, null, null) as id",
      [ORG],
    );
    expect(r2[0]!.id).toBe(antiga);
    expect((await retrato(antiga)).phone_number).toBe("+5511984400999");
    expect(await recusou(antiga)).toBe(true);
  });
});

describe("o número da recusa", () => {
  it("é gravado na hora da recusa, na forma canônica, e a recusa de novo não o troca", async () => {
    const id = await fichaSemRecusa("+5511984401001");
    await pool.query(
      "update contacts set consent = jsonb_set(consent, '{automated_service}', $2::jsonb), force_human = true where id = $1",
      [id, JSON.stringify(RECUSA)],
    );
    const r = (await retrato(id)).recusa as Record<string, unknown>;
    expect(r.declined_phone).toBe("+5511984401001");
    expect(r.declined_phone_origem).toBe("na_recusa");

    // A ingestão troca a grafia; a recusa de novo (formulário) chega sem o número.
    await pool.query(
      `update contacts set consent = jsonb_set(consent, '{automated_service}',
         jsonb_build_object('declined_at', now(), 'source', 'formulario:y')) where id = $1`,
      [id],
    );
    expect(((await retrato(id)).recusa as Record<string, unknown>).declined_phone).toBe("+5511984401001");
  });

  it("o número mandado pela sessão ou pela API na recusa nova é ignorado", async () => {
    const id = await fichaSemRecusa("+5511984401002");
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role service_role");
      await c.query(
        "update contacts set consent = jsonb_set(consent, '{automated_service}', $2::jsonb), force_human = true where id = $1",
        [id, JSON.stringify({ ...RECUSA, declined_phone: "+5511900000000" })],
      );
      const { rows } = await c.query<{ p: string }>(
        "select consent #>> '{automated_service,declined_phone}' as p from contacts where id = $1",
        [id],
      );
      expect(rows[0]!.p).toBe("+5511984401002");
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("só E.164 plausível: 0xx, 00 e o número sem DDI ficam nulos", async () => {
    const { rows } = await pool.query<{ e: string; s: string | null }>(
      `select e, public.fn_telefone_da_recusa(e) as s
         from unnest(array['011987654321', '005511987654321', '11987654321', '5511987654321', '551187654321', '+14155552671', '+011987654321']) as e`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.e, r.s]))).toEqual({
      "011987654321": null,
      "005511987654321": null,
      "11987654321": null,
      "5511987654321": "+5511987654321",
      "551187654321": "+5511987654321",
      "+14155552671": "+14155552671",
      "+011987654321": null,
    });
  });
});

describe("a recusa segue o número", () => {
  it("ficha nova com o mesmo número nasce recusada e travada", async () => {
    const tel = numero();
    const original = await fichaQueRecusou({ telefone: tel });
    // A API (servidor) troca o telefone da ficha original: a próxima mensagem do titular cria outra ficha.
    await pool.query("update contacts set phone_number = '+5511984409999' where id = $1", [original]);
    const { rows } = await pool.query<{ id: string }>(
      "select public.fn_upsert_wa_contact($1, 'c', $2, null, null, null) as id",
      [ORG, tel],
    );
    const nova = rows[0]!.id;
    expect(nova).not.toBe(original);
    const r = await retrato(nova);
    expect(r.force_human).toBe(true);
    expect(await recusou(nova)).toBe(true);
    // Leva só os fatos da recusa; os números gravados são os DESTA ficha, e nada aponta a outra.
    expect(r.recusa).toEqual({
      ...RECUSA,
      declined_phone: tel,
      declined_wa_lid: null,
      declined_phone_origem: "na_recusa",
      declined_extra_phones: [],
      declined_extra_lids: [],
    });
    expect(JSON.stringify(r.recusa)).not.toContain(original);
  });

  it("ficha nova pelo mesmo lid nasce recusada, e a ficha criada pela tela com o número também", async () => {
    const original = await fichaQueRecusou({ lid: "984400000003" });
    await pool.query("update contacts set source_metadata = source_metadata - 'waha_lid', phone_number = null where id = $1", [
      original,
    ]);
    const { rows } = await pool.query<{ id: string }>(
      "select public.fn_upsert_wa_contact($1, 'c', null, '984400000003@lid', null, null) as id",
      [ORG],
    );
    expect(rows[0]!.id).not.toBe(original);
    expect(await recusou(rows[0]!.id)).toBe(true);

    // A mesma pessoa na grafia antiga (sem o nono dígito): o par "gêmeo" que o banco aceita.
    seq += 1;
    const local = String(84400000 + seq);
    await fichaQueRecusou({ telefone: `+55119${local}` });
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: AGENT, role: "authenticated", aal: "aal1" }),
      ]);
      await c.query("set local role authenticated");
      await c.query(
        "insert into contacts (organization_id, name, source, phone_number) values ($1, 'Gêmea', 'manual', $2)",
        [ORG, `+5511${local}`],
      );
      await c.query("reset role");
      const { rows: g } = await c.query<{ r: boolean; f: boolean }>(
        `select public.fn_recusou_atendimento_automatizado(consent) as r, force_human as f
           from contacts where organization_id = $1 and name = 'Gêmea'`,
        [ORG],
      );
      expect(g[0]).toEqual({ r: true, f: true });
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("controle: número que nunca recusou nasce como sempre", async () => {
    const { rows } = await pool.query<{ id: string }>(
      "select public.fn_upsert_wa_contact($1, 'c', $2, null, null, null) as id",
      [ORG, numero()],
    );
    const r = await retrato(rows[0]!.id);
    expect(r.force_human).toBe(false);
    expect(r.recusa).toBeNull();
  });
});

describe("o que segue funcionando", () => {
  it("a anonimização de quem recusou passa", async () => {
    const id = await fichaQueRecusou();
    await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, id]);
    const { rows } = await pool.query<{ a: boolean; p: string | null }>(
      "select is_anonymized as a, phone_number as p from contacts where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({ a: true, p: null });
  });

  it("o PARAR e o 'voltar a receber' seguem mudando só o bloqueio", async () => {
    const id = await fichaQueRecusou();
    expect(await comoServidor("update contacts set is_blocked = true where id = $1", [id])).toEqual({ linhas: 1 });
    await pool.query("update contacts set is_blocked = true where id = $1", [id]);
    expect(await comoSessao(AGENT, "update contacts set is_blocked = false where id = $1", [id])).toEqual({
      linhas: 1,
    });
    expect(await comoServidor("update contacts set is_blocked = false where id = $1", [id])).toEqual({ linhas: 1 });
    expect(await recusou(id)).toBe(true);
  });

  it("a organização apagada leva as fichas que recusaram", async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into contacts (organization_id, name, source, force_human, consent)
       values ($1, 'Vai junto', 'manual', true, jsonb_build_object('automated_service', $2::jsonb)) returning id`,
      [ORG_DESCARTAVEL, JSON.stringify(RECUSA)],
    );
    await pool.query("delete from organizations where id = $1", [ORG_DESCARTAVEL]);
    expect((await retrato(rows[0]!.id)).existe).toBe(false);
  });
});

describe("as recusas de antes da migration", () => {
  it("ganham o número uma vez, sem mexer em updated_at, e reaplicar não muda nada", async () => {
    const c = await pool.connect();
    let id: string;
    try {
      await c.query("begin");
      await c.query("alter table contacts disable trigger trg_contacts_recusa_da_ia_presa_ao_titular");
      const { rows } = await c.query<{ id: string }>(
        `insert into contacts (organization_id, name, source, phone_number, force_human, consent, updated_at)
         values ($1, 'Recusa antiga', 'manual', '+5511984402001', true, '{"automated_service": false}'::jsonb, '2026-01-01T00:00:00Z')
         returning id`,
        [ORG],
      );
      id = rows[0]!.id;
      await c.query("alter table contacts enable trigger trg_contacts_recusa_da_ia_presa_ao_titular");
      await c.query("commit");
    } finally {
      c.release();
    }

    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261229183344_9844_recusa_da_ia_presa_ao_titular.sql"),
      "utf8",
    );
    const preenchimento = migration.slice(migration.indexOf("do $recusas_antigas$"), migration.indexOf("end $recusas_antigas$;") + 22);
    await pool.query(preenchimento);
    const ler = () =>
      pool.query<{ recusa: Record<string, unknown>; updated_at: Date }>(
        "select consent -> 'automated_service' as recusa, updated_at from contacts where id = $1",
        [id],
      );
    const primeira = (await ler()).rows[0]!;
    expect(primeira.recusa).toMatchObject({
      granted: false,
      valor_original: false,
      declined_phone: "+5511984402001",
      declined_phone_origem: "backfill",
    });
    expect(primeira.updated_at.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(await recusou(id)).toBe(true);

    await pool.query(preenchimento);
    expect((await ler()).rows[0]).toEqual(primeira);
  });
});

async function extra(contato: string, telefone: string | null, lid: string | null = null): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into contact_phones (organization_id, contact_id, phone_number, tipo, whatsapp, origem, wa_lid)
     values ($1, $2, $3, 'celular', 'sim', 'manual', $4) returning id`,
    [ORG, contato, telefone, lid],
  );
  return rows[0]!.id;
}

async function campo(id: string, chave: string): Promise<unknown> {
  const { rows } = await pool.query<{ v: unknown }>(
    "select consent -> 'automated_service' -> $2 as v from contacts where id = $1",
    [id, chave],
  );
  return rows[0]!.v;
}

describe("os números extras de quem recusou", () => {
  it("a sessão não apaga nem muda o número, o lid ou a ficha de um extra", async () => {
    const id = await fichaQueRecusou();
    const outro = await fichaSemRecusa();
    const tel = numero();
    const e = await extra(id, tel, "984400000010");
    for (const [sql, args] of [
      ["delete from contact_phones where id = $1", [e]],
      ["update contact_phones set phone_number = '+5511900000001' where id = $1", [e]],
      ["update contact_phones set wa_lid = null where id = $1", [e]],
      ["update contact_phones set contact_id = $2 where id = $1", [e, outro]],
    ] as const) {
      expect(await comoSessao(AGENT, sql, [...args]), sql).toEqual(NEGADO);
    }
    // Controle: o rótulo do extra muda, e o extra de uma ficha sem recusa sai.
    expect(await comoSessao(AGENT, "update contact_phones set rotulo = 'trabalho' where id = $1", [e])).toEqual({
      linhas: 1,
    });
    const livre = await extra(outro, numero());
    expect(await comoSessao(AGENT, "delete from contact_phones where id = $1", [livre])).toEqual({ linhas: 1 });
  });

  it("o extra acrescentado passa a constar da recusa, e a ficha nova com ele nasce recusada", async () => {
    const id = await fichaQueRecusou();
    const tel = numero();
    await extra(id, tel, "984400000011");
    expect(await campo(id, "declined_extra_phones")).toEqual([tel]);
    expect(await campo(id, "declined_extra_lids")).toEqual(["984400000011"]);

    // O servidor tira o extra da ficha; a próxima mensagem desse número cria outra ficha.
    await pool.query("delete from contact_phones where contact_id = $1", [id]);
    const { rows } = await pool.query<{ id: string }>(
      "select public.fn_upsert_wa_contact($1, 'c', $2, null, null, null) as id",
      [ORG, tel],
    );
    expect(rows[0]!.id).not.toBe(id);
    expect(await recusou(rows[0]!.id)).toBe(true);
    expect((await retrato(rows[0]!.id)).force_human).toBe(true);
  });

  it("o extra gravado em outra ficha com o número de quem recusou leva a recusa para ela", async () => {
    const tel = numero();
    const original = await fichaQueRecusou({ telefone: tel });
    await pool.query("update contacts set phone_number = '+5511984408888' where id = $1", [original]);
    const outra = await fichaSemRecusa();
    await extra(outra, tel);
    expect(await recusou(outra)).toBe(true);
    expect((await retrato(outra)).force_human).toBe(true);
    // Nada da ficha de origem (o número dela, o id) é copiado para a que recebe.
    const recebida = JSON.stringify((await retrato(outra)).recusa);
    expect(recebida).not.toContain("+5511984408888");
    expect(recebida).not.toContain(original);
    expect(await campo(outra, "declined_extra_phones")).toEqual([tel]);
    // LGPD: anonimizar a ficha de origem não deixa dado dela na outra, e a recusa da outra fica.
    await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, original]);
    expect(await recusou(outra)).toBe(true);
    expect(JSON.stringify((await retrato(outra)).recusa)).toBe(recebida);
  });
});

describe("o número da recusa gravado nulo é 'ainda não gravado'", () => {
  it("a ingestão completa o número e ele entra na recusa; depois, não muda", async () => {
    const id = await fichaQueRecusou({ telefone: null });
    expect(await campo(id, "declined_phone")).toBeNull();
    await pool.query("update contacts set source_metadata = jsonb_set(source_metadata, '{waha_lid}', '\"984400000020\"') where id = $1", [id]);
    expect(await campo(id, "declined_wa_lid")).toBe("984400000020");
    const { rows } = await pool.query<{ id: string }>(
      "select public.fn_upsert_wa_contact($1, 'c', '+5511984403001', '984400000020@lid', null, null) as id",
      [ORG],
    );
    expect(rows[0]!.id).toBe(id);
    expect(await campo(id, "declined_phone")).toBe("+5511984403001");
    expect(await campo(id, "declined_phone_origem")).toBe("preenchido_depois");

    expect(
      await comoServidor(
        "update contacts set consent = jsonb_set(consent, '{automated_service,declined_phone}', '\"+5511900000000\"') where id = $1",
        [id],
      ),
    ).toEqual(NEGADO);
    await pool.query("update contacts set phone_number = '+5511984403002' where id = $1", [id]);
    expect(await campo(id, "declined_phone")).toBe("+5511984403001");
  });

  it("o número que a sessão ou a API põem na ficha vazia não vira o número da recusa", async () => {
    const id = await fichaQueRecusou({ telefone: null });
    expect(await comoSessao(AGENT, "update contacts set phone_number = '+5511984403003' where id = $1 returning consent #>> '{automated_service,declined_phone}' as p", [id])).toEqual({ linhas: 1 });
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role service_role");
      const { rows } = await c.query<{ p: string | null }>(
        "update contacts set phone_number = '+5511984403003' where id = $1 returning consent #>> '{automated_service,declined_phone}' as p",
        [id],
      );
      expect(rows[0]!.p).toBeNull();
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("a recusa alcança as fichas que já existem com o mesmo número", () => {
  it("a ficha gêmea ganha a recusa, a trava e perde a autorização de IA", async () => {
    seq += 1;
    const local = String(84400000 + seq);
    const gemea = await fichaSemRecusa(`+5511${local}`);
    await pool.query(
      "update contacts set ai_authorized_at = now(), ai_authorized_reason = 'retomada_manual' where id = $1",
      [gemea],
    );
    const id = await fichaSemRecusa(`+55119${local}`);
    await pool.query(
      "update contacts set consent = jsonb_set(consent, '{automated_service}', $2::jsonb), force_human = true where id = $1",
      [id, JSON.stringify(RECUSA)],
    );
    const { rows } = await pool.query<{ r: boolean; f: boolean; a: boolean; p: string; origem: boolean }>(
      `select public.fn_recusou_atendimento_automatizado(consent) as r, force_human as f,
              ai_authorized_at is not null as a, consent #>> '{automated_service,declined_phone}' as p,
              (consent::text like '%' || $2 || '%') as origem
         from contacts where id = $1`,
      [gemea, id],
    );
    expect(rows[0]).toEqual({ r: true, f: true, a: false, p: `+55119${local}`, origem: false });
  });

  it("o preenchimento das recusas antigas também a leva à ficha gêmea", async () => {
    seq += 1;
    const local = String(84400000 + seq);
    const gemea = await fichaSemRecusa(`+5511${local}`);
    const c = await pool.connect();
    let antiga: string;
    try {
      await c.query("begin");
      await c.query("alter table contacts disable trigger trg_contacts_recusa_da_ia_presa_ao_titular");
      await c.query("alter table contacts disable trigger trg_contacts_recusa_da_ia_alcanca_o_mesmo_numero");
      const { rows } = await c.query<{ id: string }>(
        `insert into contacts (organization_id, name, source, phone_number, force_human, consent)
         values ($1, 'Recusa antiga gêmea', 'manual', $2, true, '{"automated_service": {"granted": false}}'::jsonb) returning id`,
        [ORG, `+55119${local}`],
      );
      antiga = rows[0]!.id;
      await c.query("alter table contacts enable trigger trg_contacts_recusa_da_ia_presa_ao_titular");
      await c.query("alter table contacts enable trigger trg_contacts_recusa_da_ia_alcanca_o_mesmo_numero");
      await c.query("commit");
    } finally {
      c.release();
    }
    expect(await recusou(gemea)).toBe(false);
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261229183344_9844_recusa_da_ia_presa_ao_titular.sql"),
      "utf8",
    );
    await pool.query(
      migration.slice(migration.indexOf("do $recusas_antigas$"), migration.indexOf("end $recusas_antigas$;") + 22),
    );
    expect(await recusou(gemea)).toBe(true);
    expect((await retrato(gemea)).force_human).toBe(true);
    expect(JSON.stringify((await retrato(gemea)).recusa)).not.toContain(antiga);
  });
});
