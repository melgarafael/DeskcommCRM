import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { sql } from "./gov-helpers";

/**
 * QUEM RECUSOU O ATENDIMENTO POR IA CONTINUA RECUSADO DEPOIS DA ANONIMIZAÇÃO (migration 9847).
 *
 * Contra Postgres real. A anonimização passa sempre pelo caminho de produção
 * (`fn_lgpd_cascade_redact_contact`), nunca por um UPDATE à mão, e a ficha nova
 * nasce pela ingestão (`fn_upsert_wa_contact`, como `service_role`) ou pela
 * sessão (`authenticated` com o JWT do usuário, o que o PostgREST faz).
 *
 * O que se prova: a ficha que nasce com o número (ou o `lid`, ou um extra) de
 * quem recusou e foi anonimizado nasce recusada; o que fica guardado é só a
 * marca, que não se desfaz em número sem a chave da instalação, não liga a
 * ficha nova à anonimizada (nem pela data nem pela auditoria) e não vale em
 * outra organização; a tabela é só do servidor; a chave trocada ou apagada
 * nunca quebra a ingestão nem a anonimização; e a importação em lote não
 * fica mais cara com marcas na organização.
 *
 * Comando:
 *     pnpm test:db tests/invariants/recusa-da-ia-sobrevive-a-anonimizacao.test.ts
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`, max: 4 });

const ORG = "98470000-0000-4000-8000-0000000000f1";
const OUTRA_ORG = "98470000-0000-4000-8000-0000000000f2";
const ORG_CUSTO = "98470000-0000-4000-8000-0000000000f3";
const AGENT = "98470000-0000-4000-8000-0000000000a2";
const AGENT_DA_OUTRA = "98470000-0000-4000-8000-0000000000b2";

const RECUSA = { granted: false, declined_at: "2026-12-17T12:00:00.000Z", source: "formulario:x" };

let seq = 0;
function numero(): string {
  seq += 1;
  return `+55119${String(84600000 + seq)}`;
}
function lid(): string {
  seq += 1;
  return String(984700000000 + seq);
}

async function fichaQueRecusou(
  org: string,
  opcoes: { telefone?: string | null; lid?: string; extras?: string[] } = {},
): Promise<string> {
  const telefone = opcoes.telefone === undefined ? numero() : opcoes.telefone;
  const meta = opcoes.lid ? { waha_lid: opcoes.lid } : {};
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, name, source, phone_number, source_metadata, force_human, consent)
     values ($1, 'Quem recusou', 'manual', $2, $3::jsonb, true, jsonb_build_object('automated_service', $4::jsonb))
     returning id`,
    [org, telefone, JSON.stringify(meta), JSON.stringify(RECUSA)],
  );
  const id = rows[0]!.id;
  for (const extra of opcoes.extras ?? []) {
    await pool.query(
      `insert into contact_phones (organization_id, contact_id, phone_number, tipo, whatsapp)
       values ($1, $2, $3, 'celular', 'nao_sei')`,
      [org, id, extra],
    );
  }
  return id;
}

async function fichaSemRecusa(org: string, telefone = numero()): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, name, source, phone_number) values ($1, 'Sem recusa', 'manual', $2) returning id`,
    [org, telefone],
  );
  return rows[0]!.id;
}

async function anonimizar(org: string, id: string): Promise<void> {
  await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [org, id]);
}

/** A ingestão do WhatsApp, como o servidor a chama. */
async function chegaPeloWhatsApp(org: string, telefone: string | null, waLid: string | null = null): Promise<string> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role service_role");
    const { rows } = await c.query<{ id: string }>(
      "select public.fn_upsert_wa_contact($1, 'c', $2, $3, null, null) as id",
      [org, telefone, waLid ? `${waLid}@lid` : null],
    );
    await c.query("commit");
    return rows[0]!.id;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

interface Retrato {
  recusa: Record<string, unknown> | null;
  force_human: boolean;
  recusou: boolean;
}

async function retrato(id: string): Promise<Retrato> {
  const { rows } = await pool.query<Retrato>(
    `select consent -> 'automated_service' as recusa, force_human,
            public.fn_recusou_atendimento_automatizado(consent) as recusou
       from contacts where id = $1`,
    [id],
  );
  return rows[0]!;
}

async function marcasDa(org: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "select count(*)::int as n from lgpd_marcas_da_recusa_da_ia where organization_id = $1",
    [org],
  );
  return rows[0]!.n;
}

/** Recusou, foi anonimizado: devolve o número, o `lid` e o id da ficha anonimizada. */
async function recusouEFoiAnonimizado(org = ORG): Promise<{ tel: string; waLid: string; anonimizada: string }> {
  const tel = numero();
  const waLid = lid();
  const anonimizada = await fichaQueRecusou(org, { telefone: tel, lid: waLid });
  await anonimizar(org, anonimizada);
  return { tel, waLid, anonimizada };
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values
       ($1, 'org-9847-recusa', 'Recusa Sobrevive LTDA', 'Recusa Sobrevive'),
       ($2, 'org-9847-outra', 'Outra LTDA', 'Outra'),
       ($3, 'org-9847-custo', 'Custo LTDA', 'Custo')
     on conflict (id) do nothing`,
    [ORG, OUTRA_ORG, ORG_CUSTO],
  );
  for (const [id, org] of [
    [AGENT, ORG],
    [AGENT_DA_OUTRA, OUTRA_ORG],
  ] as const) {
    await pool.query("insert into auth.users (id, email) values ($1, $2) on conflict (id) do nothing", [
      id,
      `qa-9847-${id.slice(-2)}@invariant.test`,
    ]);
    await pool.query(
      `insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, 'agent', now())
       on conflict do nothing`,
      [id, org],
    );
  }
});

afterAll(async () => {
  // A organização do custo fica: o banco é recriado por arquivo, e apagar 40 mil fichas só gastaria tempo.
  await pool.query("delete from organizations where id = any($1::uuid[])", [[ORG, OUTRA_ORG]]);
  await pool.end();
});

describe("a recusa sobrevive à anonimização", () => {
  it("T1: o número volta pelo WhatsApp e a ficha nova nasce recusada, com a trava e os números DELA", async () => {
    const { tel, anonimizada } = await recusouEFoiAnonimizado();
    const nova = await chegaPeloWhatsApp(ORG, tel);
    expect(nova).not.toBe(anonimizada);
    const r = await retrato(nova);
    expect(r.recusou).toBe(true);
    expect(r.force_human).toBe(true);
    expect(r.recusa).toMatchObject({
      granted: false,
      source: "marca_da_recusa",
      declined_phone: tel,
      declined_phone_origem: "na_recusa",
    });
  });

  it("T1b: a grafia sem o nono dígito e o número extra também nascem recusados", async () => {
    // Sem o nono dígito: a ingestão do celular antigo.
    const tel = numero();
    await anonimizar(ORG, await fichaQueRecusou(ORG, { telefone: tel }));
    const semNove = `55${tel.slice(3, 5)}${tel.slice(6)}`;
    expect((await retrato(await chegaPeloWhatsApp(ORG, semNove))).recusou).toBe(true);

    // O extra de `contact_phones`, que a cascata apaga depois.
    const extra = numero();
    await anonimizar(ORG, await fichaQueRecusou(ORG, { extras: [extra] }));
    const pelaExtra = await chegaPeloWhatsApp(ORG, extra);
    expect((await retrato(pelaExtra)).recusou).toBe(true);

    // Só o `lid`, sem número, NÃO é coberto por este PR: o `lid` não vira marca
    // (o teste "o lid posto pela tela antes da recusa" prova que nenhuma é gravada).

    // O extra acrescentado a uma ficha que já existia leva a recusa a ela.
    const outroExtra = numero();
    await anonimizar(ORG, await fichaQueRecusou(ORG, { extras: [outroExtra] }));
    const existente = await fichaSemRecusa(ORG);
    await pool.query(
      `insert into contact_phones (organization_id, contact_id, phone_number, tipo, whatsapp)
       values ($1, $2, $3, 'celular', 'nao_sei')`,
      [ORG, existente, outroExtra],
    );
    const r = await retrato(existente);
    expect(r).toMatchObject({ recusou: true, force_human: true });
    expect(r.recusa).toMatchObject({ source: "marca_da_recusa" });
  });

  it("T1c: a ficha criada pela tela com o número marcado nasce recusada, e a equipe não a desfaz", async () => {
    const { tel } = await recusouEFoiAnonimizado();
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: AGENT, role: "authenticated", aal: "aal1" }),
      ]);
      await c.query("set local role authenticated");
      const { rows } = await c.query<{ id: string }>(
        "insert into contacts (organization_id, name, source, phone_number) values ($1, 'Pela tela', 'manual', $2) returning id",
        [ORG, tel],
      );
      await c.query("savepoint s");
      const tirar = await c
        .query("update contacts set consent = consent - 'automated_service', force_human = false where id = $1", [
          rows[0]!.id,
        ])
        .then(
          () => "passou",
          (e: { code?: string }) => e.code,
        );
      expect(tirar).toBe("42501");
      await c.query("rollback to savepoint s");
      await c.query("reset role");
      const { rows: r } = await c.query<{ r: boolean; f: boolean }>(
        "select public.fn_recusou_atendimento_automatizado(consent) as r, force_human as f from contacts where id = $1",
        [rows[0]!.id],
      );
      expect(r[0]).toEqual({ r: true, f: true });
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("T2: número diferente não herda nada", async () => {
    await recusouEFoiAnonimizado();
    const r = await retrato(await chegaPeloWhatsApp(ORG, numero()));
    expect(r).toEqual({ recusa: null, force_human: false, recusou: false });
  });

  it("T3: o mesmo número em OUTRA organização não herda, e a marca dele lá é outra", async () => {
    const { tel, waLid } = await recusouEFoiAnonimizado(ORG);
    expect(await marcasDa(OUTRA_ORG)).toBe(0);
    const r = await retrato(await chegaPeloWhatsApp(OUTRA_ORG, tel, waLid));
    expect(r.recusou).toBe(false);
    expect(r.force_human).toBe(false);
    const { rows } = await pool.query<{ igual: boolean; existe_aqui: boolean; existe_la: boolean }>(
      `select private.fn_marca_da_recusa($1, 'telefone', $3) = private.fn_marca_da_recusa($2, 'telefone', $3) as igual,
              exists (select 1 from lgpd_marcas_da_recusa_da_ia
                       where organization_id = $1 and marca = private.fn_marca_da_recusa($1, 'telefone', $3)) as existe_aqui,
              exists (select 1 from lgpd_marcas_da_recusa_da_ia
                       where marca = private.fn_marca_da_recusa($2, 'telefone', $3)) as existe_la`,
      [ORG, OUTRA_ORG, tel],
    );
    expect(rows[0]).toEqual({ igual: false, existe_aqui: true, existe_la: false });
  });

  it("T4: anonimizar quem NÃO recusou não deixa marca", async () => {
    const antes = await marcasDa(ORG);
    const id = await fichaSemRecusa(ORG);
    await pool.query(
      `insert into contact_phones (organization_id, contact_id, phone_number, tipo, whatsapp)
       values ($1, $2, $3, 'celular', 'nao_sei')`,
      [ORG, id, numero()],
    );
    await anonimizar(ORG, id);
    expect(await marcasDa(ORG)).toBe(antes);
  });

  it("T5: o número digitado com 0 ou 00 também deixa marca, na forma de quem volta pelo WhatsApp", async () => {
    const tel = numero(); // +5511 9xxxxxxxx
    // `+0` + DDD (o 0 da ligação nacional) e `+00` + DDI: fora de E.164, a recusa não grava `declined_phone`.
    const nacional = `+0${tel.slice(3)}`;
    const ficha = await fichaQueRecusou(ORG, { telefone: nacional });
    expect((await retrato(ficha)).recusa).toMatchObject({ declined_phone: null });
    await anonimizar(ORG, ficha);
    expect((await retrato(await chegaPeloWhatsApp(ORG, tel))).recusou).toBe(true);

    const tel2 = numero();
    await anonimizar(ORG, await fichaQueRecusou(ORG, { telefone: `+00${tel2.slice(1)}` }));
    expect((await retrato(await chegaPeloWhatsApp(ORG, tel2))).recusou).toBe(true);
  });
});

describe("o que fica guardado é só a marca", () => {
  it("T6: a marca não é hash do número, nem com a organização, nem HMAC com outra chave, e não contém o número", async () => {
    const antes = await marcasDa(ORG);
    const tel = numero();
    await anonimizar(ORG, await fichaQueRecusou(ORG, { telefone: tel }));
    expect(await marcasDa(ORG)).toBe(antes + 1);
    const { rows } = await pool.query<Record<string, boolean | string>>(
      `with m as (select marca from lgpd_marcas_da_recusa_da_ia
                   where organization_id = $1 and marca = private.fn_marca_da_recusa($1, 'telefone', $2))
       select (select count(*) from m)::text as n,
              exists (select 1 from m where marca in (
                extensions.digest($2, 'sha256'),
                extensions.digest($1 || $2, 'sha256'),
                extensions.digest('v1|' || $1 || '|telefone|' || $2, 'sha256'),
                extensions.hmac('v1|' || $1 || '|telefone|' || $2, 'outra chave', 'sha256'))) as derivavel,
              exists (select 1 from lgpd_marcas_da_recusa_da_ia t
                       where encode(t.marca, 'hex') like '%' || right($2, 8) || '%'
                          or encode(t.chave, 'hex') like '%' || right($2, 8) || '%'
                          or t::text like '%' || right($2, 8) || '%') as contem`,
      [ORG, tel],
    );
    expect(rows[0]).toEqual({ n: "1", derivavel: false, contem: false });
    // As colunas da tabela são estas, e nenhuma aponta para a ficha.
    const { rows: colunas } = await pool.query<{ c: string }>(
      `select string_agg(column_name, ',' order by ordinal_position) as c
         from information_schema.columns where table_schema = 'public' and table_name = 'lgpd_marcas_da_recusa_da_ia'`,
    );
    expect(colunas[0]!.c).toBe("organization_id,marca,chave,origem,created_at");
  });

  it("T7: com a chave trocada o número volta sem herdar (e se conta), e a anonimização seguinte usa a nova", async () => {
    const { tel } = await recusouEFoiAnonimizado();
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(
        "update private.app_secrets set value = encode(extensions.gen_random_bytes(32), 'hex') where name = 'marca_da_recusa_da_ia'",
      );
      const { rows: mortas } = await c.query<{ n: number }>(
        `select count(*)::int as n from lgpd_marcas_da_recusa_da_ia
          where organization_id = $1 and chave <> private.fn_id_da_chave_da_marca_da_recusa()`,
        [ORG],
      );
      expect(mortas[0]!.n).toBeGreaterThan(0);
      const { rows } = await c.query<{ id: string }>(
        "select public.fn_upsert_wa_contact($1, 'c', $2, null, null, null) as id",
        [ORG, tel],
      );
      const { rows: r } = await c.query<{ r: boolean }>(
        "select public.fn_recusou_atendimento_automatizado(consent) as r from contacts where id = $1",
        [rows[0]!.id],
      );
      expect(r[0]!.r).toBe(false);

      const tel2 = numero();
      const { rows: f } = await c.query<{ id: string }>(
        `insert into contacts (organization_id, name, source, phone_number, force_human, consent)
         values ($1, 'x', 'manual', $2, true, jsonb_build_object('automated_service', $3::jsonb)) returning id`,
        [ORG, tel2, JSON.stringify(RECUSA)],
      );
      await c.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, f[0]!.id]);
      const { rows: nova } = await c.query<{ ok: boolean }>(
        `select exists (select 1 from lgpd_marcas_da_recusa_da_ia
                         where organization_id = $1 and marca = private.fn_marca_da_recusa($1, 'telefone', $2)
                           and chave = private.fn_id_da_chave_da_marca_da_recusa()) as ok`,
        [ORG, tel2],
      );
      expect(nova[0]!.ok).toBe(true);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("T7b: sem a chave, a ingestão não quebra nem herda, e a anonimização a recria e grava a marca", async () => {
    const { tel } = await recusouEFoiAnonimizado();
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("delete from private.app_secrets where name = 'marca_da_recusa_da_ia'");
      await c.query("set local role service_role");
      const { rows } = await c.query<{ id: string }>(
        "select public.fn_upsert_wa_contact($1, 'c', $2, null, null, null) as id",
        [ORG, tel],
      );
      await c.query("reset role");
      const { rows: r } = await c.query<{ r: boolean }>(
        "select public.fn_recusou_atendimento_automatizado(consent) as r from contacts where id = $1",
        [rows[0]!.id],
      );
      expect(r[0]!.r).toBe(false);

      const tel2 = numero();
      const { rows: f } = await c.query<{ id: string }>(
        `insert into contacts (organization_id, name, source, phone_number, force_human, consent)
         values ($1, 'x', 'manual', $2, true, jsonb_build_object('automated_service', $3::jsonb)) returning id`,
        [ORG, tel2, JSON.stringify(RECUSA)],
      );
      await c.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, f[0]!.id]);
      const { rows: k } = await c.query<{ chave: boolean; marca: boolean }>(
        `select exists (select 1 from private.app_secrets where name = 'marca_da_recusa_da_ia') as chave,
                exists (select 1 from lgpd_marcas_da_recusa_da_ia
                         where organization_id = $1 and marca = private.fn_marca_da_recusa($1, 'telefone', $2)) as marca`,
        [ORG, tel2],
      );
      expect(k[0]).toEqual({ chave: true, marca: true });
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("a tabela e a chave são só do servidor", () => {
  it("T9/T10: RLS sem policy, só leitura para o service_role, e nenhum papel da API alcança a chave", async () => {
    const { rows } = await pool.query<Record<string, unknown>>(
      `select c.relrowsecurity as rls,
              (select count(*)::int from pg_policies where tablename = 'lgpd_marcas_da_recusa_da_ia') as policies,
              has_table_privilege('anon', 'public.lgpd_marcas_da_recusa_da_ia', 'select') as anon_le,
              has_table_privilege('authenticated', 'public.lgpd_marcas_da_recusa_da_ia', 'select') as auth_le,
              has_table_privilege('authenticated', 'public.lgpd_marcas_da_recusa_da_ia', 'insert') as auth_grava,
              has_table_privilege('service_role', 'public.lgpd_marcas_da_recusa_da_ia', 'select') as srv_le,
              has_table_privilege('service_role', 'public.lgpd_marcas_da_recusa_da_ia', 'insert,update,delete,truncate') as srv_grava,
              has_schema_privilege('anon', 'private', 'usage')
                or has_schema_privilege('authenticated', 'private', 'usage')
                or has_schema_privilege('service_role', 'private', 'usage') as alcanca_private,
              has_function_privilege('service_role', 'private.fn_marca_da_recusa(uuid, text, text)', 'execute')
                or has_function_privilege('authenticated', 'private.fn_marca_da_recusa(uuid, text, text)', 'execute')
                or has_function_privilege('anon', 'private.fn_marca_da_recusa(uuid, text, text)', 'execute') as executa_marca,
              has_function_privilege('authenticated', 'public.fn_contacts_recusa_da_ia_marca()', 'execute')
                or has_function_privilege('anon', 'public.fn_contacts_recusa_da_ia_marca()', 'execute')
                or has_function_privilege('service_role', 'public.fn_contacts_recusa_da_ia_marca()', 'execute') as executa_gravador
         from pg_class c where c.oid = 'public.lgpd_marcas_da_recusa_da_ia'::regclass`,
    );
    expect(rows[0]).toEqual({
      rls: true,
      policies: 0,
      anon_le: false,
      auth_le: false,
      auth_grava: false,
      srv_le: true,
      srv_grava: false,
      alcanca_private: false,
      executa_marca: false,
      executa_gravador: false,
    });
  });

  it("T9: no comportamento, o servidor não grava nem apaga, e a equipe das duas organizações não lê", async () => {
    await recusouEFoiAnonimizado(ORG);
    const tentar = async (preparo: string[], comando: string, args: unknown[] = []) => {
      const c = await pool.connect();
      try {
        await c.query("begin");
        for (const p of preparo) await c.query(p);
        await c.query(comando, args);
        return "passou";
      } catch (e) {
        return (e as { code?: string }).code;
      } finally {
        await c.query("rollback");
        c.release();
      }
    };
    const servidor = ["set local role service_role"];
    expect(
      await tentar(servidor, "insert into lgpd_marcas_da_recusa_da_ia (organization_id, marca, chave) values ($1, '\\x00', '\\x00')", [ORG]),
    ).toBe("42501");
    expect(await tentar(servidor, "delete from lgpd_marcas_da_recusa_da_ia where organization_id = $1", [ORG])).toBe("42501");
    expect(await tentar(servidor, "select value from private.app_secrets")).toBe("42501");
    for (const usuario of [AGENT, AGENT_DA_OUTRA]) {
      const sessao = [
        `select set_config('request.jwt.claims', '${JSON.stringify({ sub: usuario, role: "authenticated" })}', true)`,
        "set local role authenticated",
      ];
      expect(await tentar(sessao, "select count(*) from lgpd_marcas_da_recusa_da_ia")).toBe("42501");
      expect(await tentar(sessao, "select private.fn_marca_da_recusa($1, 'telefone', '+5511999999999')", [ORG])).toBe(
        "42501",
      );
    }
    // Controle: o servidor lê.
    expect(await tentar(servidor, "select count(*) from lgpd_marcas_da_recusa_da_ia")).toBe("passou");
  });
});

describe("a marca não liga a ficha nova à anonimizada", () => {
  it("T12/T12b: a data herdada é a de agora, e a auditoria não cita o número nem a ficha anonimizada", async () => {
    const { tel, waLid, anonimizada } = await recusouEFoiAnonimizado();
    const nova = await chegaPeloWhatsApp(ORG, tel);
    const { rows } = await pool.query<{ agora: boolean; difere: boolean; fim_do_dia: boolean }>(
      `select abs(extract(epoch from now() - (c.consent #>> '{automated_service,declined_at}')::timestamptz)) < 120 as agora,
              (c.consent #>> '{automated_service,declined_at}')::timestamptz <> m.created_at as difere,
              m.created_at = date_trunc('day', m.created_at, 'UTC') as fim_do_dia
         from contacts c
         join lgpd_marcas_da_recusa_da_ia m
           on m.organization_id = $2 and m.marca = private.fn_marca_da_recusa($2, 'telefone', $3)
        where c.id = $1`,
      [nova, ORG, tel],
    );
    // A data herdada é a de quando ESTA ficha nasce recusada; a da marca é só o
    // fim do dia (UTC), e não a hora da anonimização.
    expect(rows[0]).toEqual({ agora: true, difere: true, fim_do_dia: true });

    const { rows: audit } = await pool.query<{ action: string; resource_id: string; metadata: unknown }>(
      `select action, resource_id::text, metadata from api_audit_log
        where organization_id = $1 and action like 'lgpd.refusal_mark%'
          and (resource_id = $2 or resource_id = $3)`,
      [ORG, nova, anonimizada],
    );
    expect(audit).toEqual([{ action: "lgpd.refusal_mark_matched", resource_id: nova, metadata: { via: "marca_da_recusa" } }]);
    const { rows: vaza } = await pool.query<{ n: number }>(
      `select count(*)::int as n from api_audit_log
        where organization_id = $1 and action like 'lgpd.refusal_mark%'
          and (metadata::text like '%' || right($2, 8) || '%' or metadata::text like '%' || $3 || '%'
               or metadata::text like '%' || $4 || '%')`,
      [ORG, tel, waLid, anonimizada],
    );
    expect(vaza[0]!.n).toBe(0);
  });
});

describe("corrida", () => {
  it("T13: a ficha nova chega enquanto a anonimização não confirmou: espera, nasce recusada e não trava", async () => {
    const tel = numero();
    const ficha = await fichaQueRecusou(ORG, { telefone: tel });
    const anonimiza = await pool.connect();
    const chega = await pool.connect();
    try {
      await anonimiza.query("begin");
      await anonimiza.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, ficha]);
      await chega.query("set lock_timeout = '20s'");
      const nova = chega.query<{ id: string }>(
        "insert into contacts (organization_id, name, source, phone_number) values ($1, 'No meio', 'manual', $2) returning id",
        [ORG, tel],
      );
      await new Promise((r) => setTimeout(r, 500));
      await anonimiza.query("commit");
      const { rows } = await nova;
      const r = await retrato(rows[0]!.id);
      expect(r).toMatchObject({ recusou: true, force_human: true });
      expect(await marcasDa(ORG)).toBeGreaterThan(0);
    } finally {
      await chega.query("reset lock_timeout");
      anonimiza.release();
      chega.release();
    }
  });
});

describe("o número só no telefone da ficha, a mensagem no meio da anonimização e o que a marca não guarda", () => {
  /** Recusou com o telefone vazio, e o telefone veio depois pelo servidor: `declined_phone` fica nulo. */
  async function recusouSemTelefoneDepoisPreenchido(tel: string): Promise<string> {
    const id = await fichaQueRecusou(ORG, { telefone: null });
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role service_role");
      await c.query("update contacts set phone_number = $2 where id = $1", [id, tel]);
      await c.query("commit");
    } finally {
      c.release();
    }
    expect((await retrato(id)).recusa).toMatchObject({ declined_phone: null });
    return id;
  }

  /** Abre a anonimização de `id` sem confirmar, roda `durante`, e confirma depois de `espera` ms. */
  async function noMeioDaAnonimizacao<T>(id: string, durante: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const anonimiza = await pool.connect();
    const chega = await pool.connect();
    try {
      await anonimiza.query("begin");
      await anonimiza.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, id]);
      await chega.query("set lock_timeout = '20s'");
      const pendente = durante(chega);
      await new Promise((r) => setTimeout(r, 700));
      await anonimiza.query("commit");
      return await pendente;
    } finally {
      await chega.query("reset lock_timeout");
      anonimiza.release();
      chega.release();
    }
  }

  it("controle: a recusa com o telefone só na ficha deixa marca, e a ficha nova nasce recusada", async () => {
    const tel = numero();
    await anonimizar(ORG, await recusouSemTelefoneDepoisPreenchido(tel));
    expect((await retrato(await chegaPeloWhatsApp(ORG, tel))).recusou).toBe(true);
  });

  it("corrida com o número só no telefone da ficha: a nova espera e nasce recusada", async () => {
    const tel = numero();
    const y = await recusouSemTelefoneDepoisPreenchido(tel);
    const nova = await noMeioDaAnonimizacao(y, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        "insert into contacts (organization_id, name, source, phone_number) values ($1, 'No meio', 'manual', $2) returning id",
        [ORG, tel],
      );
      return rows[0]!.id;
    });
    expect(await retrato(nova)).toMatchObject({ recusou: true, force_human: true });
  });

  it("a mensagem que chega durante a anonimização não devolve o número à ficha anonimizada", async () => {
    const tel = numero();
    const y = await fichaQueRecusou(ORG, { telefone: tel });
    const devolvida = await noMeioDaAnonimizacao(y, async (c) => {
      await c.query("begin");
      await c.query("set local role service_role");
      const { rows } = await c.query<{ id: string }>(
        "select public.fn_upsert_wa_contact($1, 'c', $2, null, 'chat-9847', 'Quem escreve') as id",
        [ORG, tel],
      );
      await c.query("commit");
      return rows[0]!.id;
    });
    expect(devolvida).not.toBe(y);
    const { rows } = await pool.query<{ phone_number: string | null; anon: boolean }>(
      "select phone_number, is_anonymized as anon from contacts where id = $1",
      [y],
    );
    expect(rows[0]).toEqual({ phone_number: null, anon: true });
    expect(await retrato(devolvida)).toMatchObject({ recusou: true, force_human: true });
    // A mensagem seguinte cai na ficha nova, não na anonimizada.
    expect(await chegaPeloWhatsApp(ORG, tel)).toBe(devolvida);
  });

  it("toda ficha anonimizada fica com a mesma trava, tenha recusado ou não, e a equipe não a solta", async () => {
    const recusou = await fichaQueRecusou(ORG);
    const naoRecusou = await fichaSemRecusa(ORG);
    await anonimizar(ORG, recusou);
    await anonimizar(ORG, naoRecusou);
    const { rows } = await pool.query<{ id: string; f: boolean }>(
      "select id, force_human as f from contacts where id = any($1::uuid[])",
      [[recusou, naoRecusou]],
    );
    expect(rows.map((r) => r.f)).toEqual([true, true]);
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: AGENT, role: "authenticated", aal: "aal1" }),
      ]);
      await c.query("set local role authenticated");
      await c.query("savepoint s");
      const passou = await c.query("update contacts set force_human = false where id = $1", [naoRecusou]).then(
        () => true,
        () => false,
      );
      if (!passou) await c.query("rollback to savepoint s");
      await c.query("reset role");
      const { rows: depois } = await c.query<{ f: boolean }>("select force_human as f from contacts where id = $1", [
        naoRecusou,
      ]);
      expect(depois[0]!.f).toBe(true);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("o lid escrito pela tela em source_metadata não vira marca, e o dono dele nasce sem recusa", async () => {
    const plantado = lid();
    const ficha = await fichaQueRecusou(ORG);
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: AGENT, role: "authenticated", aal: "aal1" }),
      ]);
      await c.query("set local role authenticated");
      const r = await c.query(
        "update contacts set source_metadata = jsonb_set(source_metadata, '{waha_lid}', to_jsonb($2::text)) where id = $1",
        [ficha, plantado],
      );
      expect(r.rowCount).toBe(1);
      await c.query("commit");
    } finally {
      c.release();
    }
    await anonimizar(ORG, ficha);
    const inocente = await chegaPeloWhatsApp(ORG, numero(), plantado);
    expect(await retrato(inocente)).toMatchObject({ recusou: false, force_human: false });
  });
});

describe("a mensagem repetida durante a anonimização", () => {
  it("a mesma mensagem repetida durante a anonimização (nada a gravar) também não cai na ficha anonimizada", async () => {
    const tel = numero();
    const y = await fichaQueRecusou(ORG, { telefone: tel });
    const mensagem = "select public.fn_upsert_wa_contact($1, 'c', $2, null, 'chat-repetida', 'Mesmo nome') as id";
    // A primeira mensagem grava tudo o que a ingestão grava; a repetida não tem o que gravar.
    expect((await pool.query<{ id: string }>(mensagem, [ORG, tel])).rows[0]!.id).toBe(y);
    const anonimiza = await pool.connect();
    const chega = await pool.connect();
    let devolvida: string;
    try {
      await anonimiza.query("begin");
      await anonimiza.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, y]);
      await chega.query("set lock_timeout = '20s'");
      const pendente = (async () => {
        await chega.query("begin");
        await chega.query("set local role service_role");
        const { rows } = await chega.query<{ id: string }>(mensagem, [ORG, tel]);
        await chega.query("commit");
        return rows[0]!.id;
      })();
      await new Promise((r) => setTimeout(r, 700));
      await anonimiza.query("commit");
      devolvida = await pendente;
    } finally {
      await chega.query("reset lock_timeout");
      anonimiza.release();
      chega.release();
    }
    expect(devolvida).not.toBe(y);
    expect(await retrato(devolvida)).toMatchObject({ recusou: true, force_human: true });
    const { rows } = await pool.query<{ p: string | null }>("select phone_number as p from contacts where id = $1", [y]);
    expect(rows[0]!.p).toBeNull();
  });
});

describe("o lid do WhatsApp não vira marca", () => {
  it("o lid posto pela tela antes da recusa entra nela (como na main), mas a anonimização não grava marca de lid", async () => {
    const plantado = lid();
    const ficha = await fichaSemRecusa(ORG);
    for (const [sql, args] of [
      [
        "update contacts set source_metadata = jsonb_set(source_metadata, '{waha_lid}', to_jsonb($2::text)) where id = $1",
        [ficha, plantado],
      ],
      [
        "update contacts set consent = jsonb_set(consent, '{automated_service}', $2::jsonb), force_human = true where id = $1",
        [ficha, JSON.stringify(RECUSA)],
      ],
    ] as const) {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: AGENT, role: "authenticated", aal: "aal1" }),
        ]);
        await c.query("set local role authenticated");
        expect((await c.query(sql, [...args])).rowCount).toBe(1);
        await c.query("commit");
      } finally {
        c.release();
      }
    }
    // O limite herdado da 9844: a recusa viva guarda esse lid enquanto a ficha existe.
    expect((await retrato(ficha)).recusa).toMatchObject({ declined_wa_lid: plantado });
    const antes = await marcasDa(ORG);
    await anonimizar(ORG, ficha);
    // Uma marca só: a do telefone da ficha. Nenhuma do lid.
    expect(await marcasDa(ORG)).toBe(antes + 1);
    expect(await retrato(await chegaPeloWhatsApp(ORG, numero(), plantado))).toMatchObject({
      recusou: false,
      force_human: false,
    });
  });
});

describe("a ficha anonimizada não diz quem recusou", () => {
  it("a que recusou e a que tinha a IA autorizada ficam iguais na trava e na autorização", async () => {
    const recusou = await fichaQueRecusou(ORG);
    const { rows: a } = await pool.query<{ id: string }>(
      `insert into contacts (organization_id, name, source, phone_number, ai_authorized_at, ai_authorized_reason)
       values ($1, 'Autorizada', 'manual', $2, now(), 'manual') returning id`,
      [ORG, numero()],
    );
    const autorizada = a[0]!.id;
    await anonimizar(ORG, recusou);
    await anonimizar(ORG, autorizada);
    const { rows } = await pool.query<{ f: boolean; em: string | null; motivo: string | null }>(
      `select force_human as f, ai_authorized_at::text as em, ai_authorized_reason as motivo
         from contacts where id = any($1::uuid[]) order by id`,
      [[recusou, autorizada]],
    );
    expect(rows).toEqual([
      { f: true, em: null, motivo: null },
      { f: true, em: null, motivo: null },
    ]);
    // E não volta a ter autorização depois.
    await pool.query("update contacts set ai_authorized_at = now(), ai_authorized_reason = 'manual' where id = $1", [
      autorizada,
    ]);
    const { rows: depois } = await pool.query<{ em: string | null }>(
      "select ai_authorized_at::text as em from contacts where id = $1",
      [autorizada],
    );
    expect(depois[0]!.em).toBeNull();
  });

  it("as conversas da que recusou, da que passou para a equipe e da que tinha a IA autorizada ficam com a mesma trava", async () => {
    const { rows: sessao } = await pool.query<{ id: string }>(
      `insert into channel_sessions (organization_id, provider, waha_session_name, webhook_secret_encrypted)
       values ($1, 'waha', 'sessao-9847', '\\x00') returning id`,
      [ORG],
    );
    const recusou = await fichaQueRecusou(ORG);
    const equipe = await fichaSemRecusa(ORG);
    await pool.query("update contacts set force_human = true where id = $1", [equipe]);
    const { rows: a } = await pool.query<{ id: string }>(
      `insert into contacts (organization_id, name, source, phone_number, ai_authorized_at, ai_authorized_reason)
       values ($1, 'Autorizada', 'manual', $2, now(), 'manual') returning id`,
      [ORG, numero()],
    );
    const autorizada = a[0]!.id;
    const fichas = [recusou, equipe, autorizada];
    await pool.query(
      `insert into conversations (organization_id, contact_id, channel, status, channel_session_id)
       select $1, x, 'whatsapp', 'open', $3 from unnest($2::uuid[]) x`,
      [ORG, fichas, sessao[0]!.id],
    );
    const travas = async () =>
      (
        await pool.query<{ t: boolean }>(
          "select contato_trava_humano as t from conversations where contact_id = any($1::uuid[]) order by array_position($1::uuid[], contact_id)",
          [fichas],
        )
      ).rows.map((r) => r.t);
    // Controle: antes da anonimização, só a autorizada está sem a trava.
    expect(await travas()).toEqual([true, true, false]);
    for (const id of fichas) await anonimizar(ORG, id);
    expect(await travas()).toEqual([true, true, true]);
  });

  it("o preenchimento das já anonimizadas passa com 20 mil fichas e não deixa gatilho desligado", () => {
    const org = "98470000-0000-4000-8000-0000000000f4";
    // O estado de antes desta versão: anonimizadas sem a trava e com a autorização.
    sql(`
      insert into organizations (id, slug, legal_name, display_name) values ('${org}', 'org-9847-preenche', 'P', 'P')
      on conflict do nothing;
      alter table public.contacts disable trigger trg_contacts_anonimizada_fica_com_a_equipe;
      insert into contacts (organization_id, display_name, is_anonymized, anonymized_at, force_human, ai_authorized_at, ai_authorized_reason)
        select '${org}', 'Cliente Anonimizado #' || g, true, now(),
               -- Metade já com a trava e sem autorização (o UPDATE das fichas não as toca):
               -- só o preenchimento das conversas as corrige.
               g % 2 = 0, case when g % 2 = 1 then now() end, case when g % 2 = 1 then 'manual' end
          from generate_series(1, 20000) g;
      alter table public.contacts enable trigger trg_contacts_anonimizada_fica_com_a_equipe;
      insert into channel_sessions (organization_id, provider, waha_session_name, webhook_secret_encrypted)
        values ('${org}', 'waha', 'sessao-9847-preenche', '\\x00');
    `);
    // Uma conversa por ficha, sem a trava (o estado de antes desta versão), em lotes.
    for (let lote = 0; lote < 5; lote++) {
      sql(`
        insert into conversations (organization_id, contact_id, channel, status, channel_session_id)
        select '${org}', c.id, 'whatsapp', 'open', (select id from channel_sessions where organization_id = '${org}')
          from (select id from contacts where organization_id = '${org}' order by id offset ${lote * 4000} limit 4000) c;
      `);
    }
    // Um banco de antes da 9848 podia ter a trava das conversas fora de sincronia com o
    // contato; desde a 9848 o gatilho a recalcula em toda edição. Para montar esse estado
    // antigo, o gatilho fica desligado só durante esta edição.
    sql(`
      alter table public.conversations disable trigger trg_conversa_calcula_trava_do_contato;
      update conversations set contato_trava_humano = false where organization_id = '${org}';
      alter table public.conversations enable trigger trg_conversa_calcula_trava_do_contato;
    `);
    expect(sql(`select count(*) from conversations where organization_id = '${org}' and not contato_trava_humano;`)).toBe("20000");
    // O bloco é lido da migration, não copiado.
    const arquivo = readdirSync(join(process.cwd(), "supabase/migrations")).find((n) => /^\d{14}_9847_.*\.sql$/.test(n))!;
    const mig = readFileSync(join(process.cwd(), "supabase/migrations", arquivo), "utf8");
    const bloco = mig.slice(mig.indexOf("do $anonimizadas$"), mig.indexOf("end $anonimizadas$;") + "end $anonimizadas$;".length);
    expect(bloco).toContain("update public.contacts c set force_human = true");
    sql(bloco);
    const saida = sql(`
      select count(*) from contacts
       where is_anonymized and (force_human is distinct from true or ai_authorized_at is not null or ai_authorized_reason is not null);
      select count(*) from conversations v join contacts c on c.id = v.contact_id
       where c.is_anonymized and not v.contato_trava_humano;
      select string_agg(tgname::text || '=' || tgenabled::text, ',' order by tgname) from pg_trigger
       where tgrelid = 'public.contacts'::regclass and tgname in ('trg_contact_redaction_lock', 'trg_contacts_updated_at');
    `).split("\n");
    expect(saida).toEqual(["0", "0", "trg_contact_redaction_lock=O,trg_contacts_updated_at=O"]);
  }, 180_000);
});

describe("custo por linha", () => {
  it("T11: as funções de herança rodam sem JIT, e a sonda da marca vai pela chave primária", async () => {
    const { rows } = await pool.query<{ proname: string; cfg: string[] }>(
      `select proname, proconfig as cfg from pg_proc
        where proname in ('fn_contacts_recusa_da_ia_segue_o_numero', 'fn_contact_phones_recusa_da_ia_segue_o_numero')
        order by proname`,
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.cfg, r.proname).toEqual(
        expect.arrayContaining(["plan_cache_mode=force_generic_plan", "enable_seqscan=off", "jit=off"]),
      );
    }
    const plano = sql(`
      set plan_cache_mode = force_generic_plan;
      set enable_seqscan = off;
      prepare sonda(uuid, bytea, bytea) as
        select 1 from public.lgpd_marcas_da_recusa_da_ia m where m.organization_id = $1 and m.marca = any (array[$2, $3]);
      explain execute sonda('${ORG_CUSTO}', '\\x00', '\\x01');
      prepare existe(uuid) as select exists (select 1 from public.lgpd_marcas_da_recusa_da_ia m where m.organization_id = $1);
      explain execute existe('${ORG_CUSTO}');
    `);
    expect(plano).toMatch(/Index (Only )?Scan using lgpd_marcas_da_recusa_da_ia_pkey/);
    expect(plano).not.toMatch(/Seq Scan/);
  });

  it("T11: 40 mil fichas em lotes de 4.000 numa organização com 500 marcas, e o lote não fica mais caro", () => {
    sql(`
      insert into public.lgpd_marcas_da_recusa_da_ia (organization_id, marca, chave)
      select '${ORG_CUSTO}', extensions.gen_random_bytes(32), private.fn_id_da_chave_da_marca_da_recusa()
        from generate_series(1, 500)
      on conflict do nothing;
    `);
    const tempos: number[] = [];
    for (let lote = 0; lote < 10; lote++) {
      const de = lote * 4000 + 1;
      const inicio = performance.now();
      sql(`
        insert into public.contacts (organization_id, display_name, phone_number)
        select '${ORG_CUSTO}', 'Lote ' || g, '+55119' || lpad(g::text, 8, '0')
          from generate_series(${de}, ${de + 3999}) g;
      `);
      tempos.push((performance.now() - inicio) / 1000);
    }
    const resumo = tempos.map((t) => t.toFixed(2)).join(" ");
    // A régua de fn-contatos-da-busca-usa-o-indice: sem curva (o último lote
    // não passa de 2× o primeiro, com folga para o ruído), e nada de N².
    expect(tempos[9]!, resumo).toBeLessThanOrEqual(2 * tempos[0]! + 1);
    expect(Math.max(...tempos), resumo).toBeLessThan(10);
    console.info(`T11 lotes (s): ${resumo}`);
  }, 180_000);
});

describe("idempotência", () => {
  it("T14: reaplicar a migration não troca a chave, e as marcas seguem casando", async () => {
    const { tel } = await recusouEFoiAnonimizado();
    const antes = (await pool.query<{ v: string }>("select value as v from private.app_secrets where name = 'marca_da_recusa_da_ia'"))
      .rows[0]!.v;
    const arquivo = readdirSync(join(process.cwd(), "supabase/migrations")).find((n) =>
      /^\d{14}_9847_.*\.sql$/.test(n),
    );
    expect(arquivo).toBeDefined();
    await pool.query(readFileSync(join(process.cwd(), "supabase/migrations", arquivo!), "utf8"));
    const depois = (await pool.query<{ v: string }>("select value as v from private.app_secrets where name = 'marca_da_recusa_da_ia'"))
      .rows[0]!.v;
    expect(depois).toBe(antes);
    expect((await retrato(await chegaPeloWhatsApp(ORG, tel))).recusou).toBe(true);
  });
});
