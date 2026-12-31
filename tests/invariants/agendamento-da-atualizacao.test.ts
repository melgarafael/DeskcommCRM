import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * O agendamento da atualização do servidor, medido no banco de verdade.
 *
 * `system_update_schedules` guarda a INTENÇÃO e `fn_system_update_dispatch_schedule`
 * a transforma em run, dentro do heartbeat do agente. Os testes de unidade
 * mockam o banco, então só aqui se prova o que importa:
 *
 *  - a tabela é da instalação: RLS ligada, zero policy e nenhum privilégio para
 *    `anon`/`authenticated` (nem explícito, nem pelo default ACL do baseline);
 *  - a função só executa para o `service_role`;
 *  - no máximo um agendamento pendente;
 *  - a corrida: dois heartbeats concorrentes geram UM run, e o perdedor responde
 *    `none` (não `deferred`);
 *  - o TETO de atraso: vencido há mais de 30 min não despacha, e segue `scheduled`;
 *  - o autor precisa seguir sendo dono pleno (`platform_admins.scope = 'full'`, não
 *    revogado): revogado, nulo ou `support_readonly` é dispensado (`author_revoked`);
 *  - as duas cercas que já existiam (índice único do run em andamento e o
 *    gatilho de extensão em preparo) adiam o despacho sem derrubar o agendamento.
 *
 * Dados sintéticos apenas.
 */

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 12,
});

// Os autores sintéticos do agendamento: só o DONO (escopo pleno, não revogado) pode ter
// o agendamento despachado.
const DONO = "dddddddd-9755-4000-8000-000000000001";
const REVOGADO = "dddddddd-9755-4000-8000-000000000002";
const SOMENTE_LEITURA = "dddddddd-9755-4000-8000-000000000003";
const USUARIOS = [DONO, REVOGADO, SOMENTE_LEITURA];

beforeAll(async () => {
  await pool.query("delete from public.platform_admins where user_id = any($1::uuid[])", [
    USUARIOS,
  ]);
  await pool.query(
    `insert into auth.users (id, email)
     select u, u || '@invariant.test' from unnest($1::uuid[]) as u
     on conflict (id) do nothing`,
    [USUARIOS],
  );
  await pool.query(
    `insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason, revoked_at)
     values ($1, $1, 'full', false, 'invariante 9755', null),
            ($2, $1, 'full', false, 'invariante 9755', now()),
            ($3, $1, 'support_readonly', false, 'invariante 9755', null)`,
    [DONO, REVOGADO, SOMENTE_LEITURA],
  );
});
afterAll(async () => {
  await pool.query("delete from public.system_update_schedules");
  await pool.query("delete from public.platform_admins where user_id = any($1::uuid[])", [
    USUARIOS,
  ]);
  await pool.query("delete from auth.users where id = any($1::uuid[])", [USUARIOS]);
  await pool.end();
});

const query = (texto: string, params: unknown[] = []) => pool.query(texto, params);

type Despacho = {
  outcome: "none" | "dispatched" | "deferred" | "dismissed";
  reason?: string;
  run_id?: string;
  schedule_id?: string;
  created_by?: string | null;
  to_version?: string;
};

async function despachar(cliente: pg.Pool | pg.PoolClient = pool, versao = "1.0.0") {
  const r = await cliente.query("select public.fn_system_update_dispatch_schedule($1) as r", [
    versao,
  ]);
  return r.rows[0].r as Despacho;
}

/** Insere um agendamento; por padrão já vencido há um minuto e do DONO da instalação. */
async function agendar(
  opcoes: { vencidoHa?: string; status?: string; criadoPor?: string | null } = {},
) {
  const { vencidoHa = "1 minute", status = "scheduled" } = opcoes;
  // `criadoPor: null` explícito é o autor apagado; sem a chave, é o DONO.
  const criadoPor = "criadoPor" in opcoes ? opcoes.criadoPor : DONO;
  const r = await query(
    `insert into public.system_update_schedules (scheduled_at, to_version, status, created_by)
     values (now() - $1::interval, '1.1.0', $2, $3) returning id`,
    [vencidoHa, status, criadoPor],
  );
  return r.rows[0].id as string;
}

async function contar(tabela: string, onde = "true") {
  const r = await query(`select count(*)::int as n from public.${tabela} where ${onde}`);
  return r.rows[0].n as number;
}

beforeEach(async () => {
  await query("delete from public.system_update_schedules");
  await query("delete from public.system_update_runs");
  await query("delete from public.extension_operations");
});

describe("a tabela é da instalação, não do inquilino", () => {
  it("RLS ligada e ZERO policy", async () => {
    const rls = await query(
      "select relrowsecurity from pg_class where oid = 'public.system_update_schedules'::regclass",
    );
    expect(rls.rows[0].relrowsecurity).toBe(true);
    const policies = await query(
      "select policyname from pg_policies where tablename = 'system_update_schedules'",
    );
    expect(policies.rows).toEqual([]);
  });

  it("`anon` e `authenticated` não têm NENHUM privilégio — nem de tabela, nem de coluna", async () => {
    const privilegios = "select,insert,update,delete,truncate,references,trigger";
    for (const papel of ["anon", "authenticated"]) {
      const tabela = await query(
        "select has_table_privilege($1, 'public.system_update_schedules', $2) as tem",
        [papel, privilegios],
      );
      expect(tabela.rows[0].tem, `${papel} tem privilégio de tabela`).toBe(false);
      // `has_table_privilege` com lista devolve true se QUALQUER um existe; confere um a um.
      for (const p of privilegios.split(",")) {
        const um = await query(
          "select has_table_privilege($1, 'public.system_update_schedules', $2) as tem",
          [papel, p],
        );
        expect(um.rows[0].tem, `${papel} tem ${p}`).toBe(false);
      }
      const colunas = await query(
        `select has_any_column_privilege($1, 'public.system_update_schedules', 'select,insert,update,references') as tem`,
        [papel],
      );
      expect(colunas.rows[0].tem, `${papel} tem privilégio de coluna`).toBe(false);
    }
  });

  it("a ACL da tabela só lista o dono e o service_role (nada para PUBLIC, anon ou authenticated)", async () => {
    const r = await query(`
      select coalesce(a.grantee::regrole::text, 'PUBLIC') as grantee
        from pg_class c, lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
       where c.oid = 'public.system_update_schedules'::regclass
       group by 1
       order by 1`);
    const quem = r.rows.map((x: { grantee: string }) => x.grantee);
    expect(quem).not.toContain("PUBLIC");
    expect(quem).not.toContain("anon");
    expect(quem).not.toContain("authenticated");
    expect(quem).toContain("service_role");
  });

  it("na prática: `anon` e `authenticated` levam permission denied; o `service_role` lê e escreve", async () => {
    for (const papel of ["anon", "authenticated"]) {
      const c = await pool.connect();
      try {
        await c.query(`set role ${papel}`);
        await expect(c.query("select * from public.system_update_schedules")).rejects.toMatchObject(
          {
            code: "42501",
          },
        );
        await expect(
          c.query("insert into public.system_update_schedules (scheduled_at) values (now())"),
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await c.query("reset role");
        c.release();
      }
    }
    const c = await pool.connect();
    try {
      await c.query("set role service_role");
      await c.query(
        "insert into public.system_update_schedules (scheduled_at, to_version) values (now() + interval '1 hour', '1.1.0')",
      );
      const lido = await c.query("select count(*)::int as n from public.system_update_schedules");
      expect(lido.rows[0].n).toBe(1);
    } finally {
      await c.query("reset role");
      c.release();
    }
  });
});

describe("fn_system_update_dispatch_schedule — quem pode executar", () => {
  const assinatura = "public.fn_system_update_dispatch_schedule(text)";

  it("sem execute para PUBLIC, anon e authenticated; só o service_role executa", async () => {
    for (const papel of ["anon", "authenticated"]) {
      const r = await query("select has_function_privilege($1, $2, 'execute') as tem", [
        papel,
        assinatura,
      ]);
      expect(r.rows[0].tem, `${papel} executa a função`).toBe(false);
    }
    const sr = await query("select has_function_privilege('service_role', $1, 'execute') as tem", [
      assinatura,
    ]);
    expect(sr.rows[0].tem).toBe(true);
    const acl = await query(
      `
      select coalesce(a.grantee::regrole::text, 'PUBLIC') as grantee
        from pg_proc p, lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       where p.oid = $1::regprocedure
         and a.privilege_type = 'EXECUTE'`,
      [assinatura],
    );
    const quem = acl.rows.map((x: { grantee: string }) => x.grantee);
    expect(quem).not.toContain("PUBLIC");
    expect(quem).toContain("service_role");
  });

  it("na prática: chamar como anon ou authenticated é permission denied, e nada é despachado", async () => {
    await agendar();
    for (const papel of ["anon", "authenticated"]) {
      const c = await pool.connect();
      try {
        await c.query(`set role ${papel}`);
        await expect(despachar(c)).rejects.toMatchObject({ code: "42501" });
      } finally {
        await c.query("reset role");
        c.release();
      }
    }
    expect(await contar("system_update_runs")).toBe(0);
    expect(await contar("system_update_schedules", "status = 'scheduled'")).toBe(1);
  });

  it("é security definer com search_path fixo (não herda o do chamador)", async () => {
    const r = await query("select prosecdef, proconfig from pg_proc where oid = $1::regprocedure", [
      assinatura,
    ]);
    expect(r.rows[0].prosecdef).toBe(true);
    expect((r.rows[0].proconfig as string[]).join(",")).toMatch(/search_path=public, pg_temp/);
  });

  it("o service_role despacha de verdade", async () => {
    await agendar();
    const c = await pool.connect();
    try {
      await c.query("set role service_role");
      expect((await despachar(c)).outcome).toBe("dispatched");
    } finally {
      await c.query("reset role");
      c.release();
    }
  });
});

describe("no máximo um agendamento pendente", () => {
  it("o segundo `scheduled` é recusado pelo índice único (23505)", async () => {
    await agendar({ vencidoHa: "-1 hour" });
    await expect(agendar({ vencidoHa: "-2 hours" })).rejects.toMatchObject({
      code: "23505",
      constraint: "uniq_system_update_schedules_scheduled",
    });
    expect(await contar("system_update_schedules")).toBe(1);
  });

  it("cancelados, despachados e dispensados não contam: a história pode ser longa", async () => {
    await agendar({ status: "cancelled" });
    await agendar({ status: "cancelled" });
    await agendar({ status: "dispatched" });
    await agendar({ status: "dismissed" });
    await agendar({ vencidoHa: "-1 hour" });
    expect(await contar("system_update_schedules", "status = 'scheduled'")).toBe(1);
  });

  it("status fora do vocabulário é recusado pelo CHECK (23514)", async () => {
    await expect(agendar({ status: "pausado" })).rejects.toMatchObject({ code: "23514" });
  });
});

describe("despacho — o caminho feliz e o que ele grava", () => {
  it("vencido: cria UM run `dispatched` com a versão travada e marca o agendamento", async () => {
    const id = await agendar();
    const r = await despachar(pool, "1.0.0");
    expect(r.outcome).toBe("dispatched");
    expect(r.schedule_id).toBe(id);
    expect(r.to_version).toBe("1.1.0");

    const runs = await query("select * from public.system_update_runs");
    expect(runs.rows).toHaveLength(1);
    expect(runs.rows[0]).toMatchObject({
      id: r.run_id,
      status: "dispatched",
      from_version: "1.0.0",
      to_version: "1.1.0",
      force_requested: false,
    });
    const ag = await query("select * from public.system_update_schedules where id = $1", [id]);
    expect(ag.rows[0]).toMatchObject({
      status: "dispatched",
      run_id: r.run_id,
      deferred_reason: null,
      deferred_at: null,
    });
    expect(ag.rows[0].resolved_at).not.toBeNull();
  });

  it("o autor do agendamento vira `requested_by` do run", async () => {
    const usuario = randomUUID();
    await query("insert into auth.users (id, email) values ($1, $2)", [
      usuario,
      `${usuario}@invariant.test`,
    ]);
    await query(
      `insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
       values ($1, $1, 'full', false, 'invariante 9755')`,
      [usuario],
    );
    try {
      await agendar({ criadoPor: usuario });
      const r = await despachar();
      expect(r.created_by).toBe(usuario);
      const run = await query("select requested_by from public.system_update_runs where id = $1", [
        r.run_id,
      ]);
      expect(run.rows[0].requested_by).toBe(usuario);
    } finally {
      await query("delete from public.system_update_schedules");
      await query("delete from public.system_update_runs");
      await query("delete from public.platform_admins where user_id = $1", [usuario]);
      await query("delete from auth.users where id = $1", [usuario]);
    }
  });

  it("repetir a chamada depois do despacho devolve `none` e NÃO cria outro run", async () => {
    await agendar();
    expect((await despachar()).outcome).toBe("dispatched");
    // Sem o filtro `status = 'scheduled'` a mesma linha (já vencida) seria escolhida de novo.
    for (let i = 0; i < 3; i++) expect((await despachar()).outcome).toBe("none");
    expect(await contar("system_update_runs")).toBe(1);
    expect(await contar("system_update_schedules", "status = 'dispatched'")).toBe(1);
  });

  it("agendamento no futuro devolve `none` e não toca em nada", async () => {
    await agendar({ vencidoHa: "-30 minutes" });
    expect(await despachar()).toEqual({ outcome: "none" });
    expect(await contar("system_update_runs")).toBe(0);
    const ag = await query(
      "select status, run_id, deferred_reason from public.system_update_schedules",
    );
    expect(ag.rows[0]).toEqual({ status: "scheduled", run_id: null, deferred_reason: null });
  });

  it("cancelado ou dispensado, ainda que vencido, nunca vira run", async () => {
    await agendar({ status: "cancelled" });
    await agendar({ status: "dismissed" });
    expect(await despachar()).toEqual({ outcome: "none" });
    expect(await contar("system_update_runs")).toBe(0);
  });

  it("sem nenhum agendamento: `none`", async () => {
    expect(await despachar()).toEqual({ outcome: "none" });
  });

  it("versão instalada nula vira texto vazio no run (o agente antigo não manda)", async () => {
    await agendar();
    const r = await query("select public.fn_system_update_dispatch_schedule(null) as r");
    expect((r.rows[0].r as Despacho).outcome).toBe("dispatched");
    const run = await query("select from_version from public.system_update_runs");
    expect(run.rows[0].from_version).toBe("");
  });
});

describe("despacho — o teto de atraso (30 min)", () => {
  it("⭐ vencido há MAIS de 30 minutos: `none`, sem run, e o agendamento segue `scheduled`", async () => {
    const id = await agendar({ vencidoHa: "31 minutes" });
    expect(await despachar()).toEqual({ outcome: "none" });
    expect(await contar("system_update_runs")).toBe(0);
    const ag = await query(
      "select status, run_id, deferred_reason, reason, resolved_at from public.system_update_schedules where id = $1",
      [id],
    );
    expect(ag.rows[0]).toEqual({
      status: "scheduled",
      run_id: null,
      deferred_reason: null,
      reason: null,
      resolved_at: null,
    });
  });

  it("vencido há MENOS de 30 minutos ainda despacha", async () => {
    await agendar({ vencidoHa: "29 minutes" });
    expect((await despachar()).outcome).toBe("dispatched");
  });

  it("o agendamento atrasado não bloqueia: o admin troca o horário e o novo despacha", async () => {
    const id = await agendar({ vencidoHa: "2 hours" });
    expect(await despachar()).toEqual({ outcome: "none" });
    await query(
      "update public.system_update_schedules set scheduled_at = now() - interval '1 minute' where id = $1",
      [id],
    );
    expect((await despachar()).outcome).toBe("dispatched");
  });
});

describe("despacho — o autor precisa seguir sendo dono pleno da instalação", () => {
  async function dispensado(id: string) {
    const ag = await query(
      "select status, reason, deferred_reason, deferred_at, run_id, resolved_at from public.system_update_schedules where id = $1",
      [id],
    );
    return ag.rows[0];
  }

  it("⭐ autor revogado: `dismissed`/`author_revoked`, sem run", async () => {
    const id = await agendar({ criadoPor: REVOGADO });
    expect(await despachar()).toEqual({
      outcome: "dismissed",
      reason: "author_revoked",
      schedule_id: id,
    });
    expect(await contar("system_update_runs")).toBe(0);
    const ag = await dispensado(id);
    expect(ag).toMatchObject({
      status: "dismissed",
      reason: "author_revoked",
      deferred_reason: null,
      deferred_at: null,
      run_id: null,
    });
    expect(ag.resolved_at).not.toBeNull();
    // Dispensado não volta: o próximo heartbeat não acha nada.
    expect(await despachar()).toEqual({ outcome: "none" });
  });

  it("⭐ autor nulo (usuário apagado): `dismissed`/`author_revoked`, sem run", async () => {
    const id = await agendar({ criadoPor: null });
    expect(await despachar()).toEqual({
      outcome: "dismissed",
      reason: "author_revoked",
      schedule_id: id,
    });
    expect(await contar("system_update_runs")).toBe(0);
  });

  it("⭐ autor `support_readonly` (rebaixado): dispensado, sem run", async () => {
    const id = await agendar({ criadoPor: SOMENTE_LEITURA });
    expect((await despachar()).outcome).toBe("dismissed");
    expect((await dispensado(id)).reason).toBe("author_revoked");
    expect(await contar("system_update_runs")).toBe(0);
  });

  it("autor que nunca foi administrador da plataforma: dispensado", async () => {
    const intruso = randomUUID();
    await query("insert into auth.users (id, email) values ($1, $2)", [
      intruso,
      `${intruso}@invariant.test`,
    ]);
    try {
      await agendar({ criadoPor: intruso });
      expect((await despachar()).outcome).toBe("dismissed");
      expect(await contar("system_update_runs")).toBe(0);
    } finally {
      await query("delete from public.system_update_schedules");
      await query("delete from auth.users where id = $1", [intruso]);
    }
  });

  it("a revogação vale NA HORA do despacho: o dono revogado depois de agendar é dispensado", async () => {
    const id = await agendar();
    await query("update public.platform_admins set revoked_at = now() where user_id = $1", [DONO]);
    try {
      expect((await despachar()).outcome).toBe("dismissed");
      expect((await dispensado(id)).reason).toBe("author_revoked");
    } finally {
      await query("update public.platform_admins set revoked_at = null where user_id = $1", [DONO]);
    }
  });
});

describe("despacho — a corrida de dois heartbeats", () => {
  it("o segundo heartbeat, com o primeiro ainda dentro da transação, responde `none` na hora", async () => {
    await agendar();
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query("begin");
      expect((await despachar(a)).outcome).toBe("dispatched");
      // `for update skip locked`: B não espera por A (sem ele, B bloquearia no índice do run).
      await b.query("set statement_timeout = '4s'");
      const doSegundo = await despachar(b);
      expect(doSegundo).toEqual({ outcome: "none" });
      await a.query("commit");
    } finally {
      await a.query("rollback").catch(() => undefined);
      await b.query("reset statement_timeout").catch(() => undefined);
      a.release();
      b.release();
    }
    expect(await contar("system_update_runs")).toBe(1);
    expect(await contar("system_update_schedules", "status = 'dispatched'")).toBe(1);
    // O perdedor não deixou rastro de adiamento na linha do vencedor.
    expect(await contar("system_update_schedules", "deferred_reason is not null")).toBe(0);
  });

  it("dez heartbeats ao mesmo tempo geram exatamente 1 run e 1 agendamento `dispatched`", async () => {
    const id = await agendar();
    const clientes = await Promise.all(Array.from({ length: 10 }, () => pool.connect()));
    try {
      const resultados = await Promise.all(clientes.map((c) => despachar(c)));
      const dispatched = resultados.filter((r) => r.outcome === "dispatched");
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.schedule_id).toBe(id);
      // Quem perdeu a corrida ouve `none`, não `deferred`: nada foi tentado nem adiado.
      expect(resultados.filter((r) => r.outcome === "none")).toHaveLength(9);
    } finally {
      for (const c of clientes) c.release();
    }
    expect(await contar("system_update_runs")).toBe(1);
    expect(await contar("system_update_runs", "status = 'dispatched'")).toBe(1);
    expect(await contar("system_update_schedules", "status = 'dispatched'")).toBe(1);
    expect(await contar("system_update_schedules", "deferred_reason is not null")).toBe(0);
  });
});

describe("despacho — as cercas que já existiam adiam, não derrubam", () => {
  async function prepararExtensao() {
    await query(
      `insert into public.extension_operations (id, kind, status, request_fingerprint, request)
       values ($1, 'install', 'preparing', repeat('a', 64), '{}'::jsonb)`,
      [randomUUID()],
    );
  }

  it("extensão em `preparing` (P0001): `deferred`/`extension_preparing`, sem run, segue `scheduled`", async () => {
    const id = await agendar();
    await prepararExtensao();
    const r = await despachar();
    expect(r).toEqual({ outcome: "deferred", reason: "extension_preparing", schedule_id: id });
    expect(await contar("system_update_runs")).toBe(0);
    const ag = await query("select * from public.system_update_schedules where id = $1", [id]);
    expect(ag.rows[0]).toMatchObject({
      status: "scheduled",
      run_id: null,
      deferred_reason: "extension_preparing",
    });
    expect(ag.rows[0].deferred_at).not.toBeNull();
  });

  it("o adiamento repetido não reescreve `deferred_at`, e quando a extensão termina o despacho acontece", async () => {
    const id = await agendar();
    await prepararExtensao();
    await despachar();
    const antes = (
      await query("select deferred_at from public.system_update_schedules where id = $1", [id])
    ).rows[0].deferred_at as Date;
    expect((await despachar()).outcome).toBe("deferred");
    const depois = (
      await query("select deferred_at from public.system_update_schedules where id = $1", [id])
    ).rows[0].deferred_at as Date;
    expect(depois.getTime()).toBe(antes.getTime());

    await query("update public.extension_operations set status = 'cancelled'");
    expect((await despachar()).outcome).toBe("dispatched");
    const ag = await query(
      "select status, deferred_reason, deferred_at from public.system_update_schedules",
    );
    expect(ag.rows[0]).toEqual({ status: "dispatched", deferred_reason: null, deferred_at: null });
    expect(await contar("system_update_runs")).toBe(1);
  });

  it("run `dispatched` já existente (23505): `deferred`/`run_in_progress`, o run alheio fica intacto", async () => {
    const id = await agendar();
    const existente = (
      await query(
        "insert into public.system_update_runs (status) values ('dispatched') returning id",
      )
    ).rows[0].id as string;
    const r = await despachar();
    expect(r).toEqual({ outcome: "deferred", reason: "run_in_progress", schedule_id: id });
    expect(await contar("system_update_runs")).toBe(1);
    const run = await query("select id, status from public.system_update_runs");
    expect(run.rows[0]).toEqual({ id: existente, status: "dispatched" });
    const ag = await query(
      "select status, run_id, deferred_reason from public.system_update_schedules",
    );
    expect(ag.rows[0]).toEqual({
      status: "scheduled",
      run_id: null,
      deferred_reason: "run_in_progress",
    });
  });

  it("⭐ OUTRA violação de unicidade (não a do run em andamento) NÃO vira `run_in_progress`", async () => {
    await agendar();
    // Um índice único alheio sobre `to_version`, mais um run já terminado com o mesmo
    // alvo: o insert do despacho viola ESSE índice, e não `uniq_system_update_runs_dispatched`.
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(
        "create unique index tmp_9755_to_version on public.system_update_runs (to_version)",
      );
      await c.query(
        "insert into public.system_update_runs (status, to_version) values ('failed', '1.1.0')",
      );
      await expect(despachar(c)).rejects.toMatchObject({
        code: "23505",
        constraint: "tmp_9755_to_version",
      });
    } finally {
      await c.query("rollback");
      c.release();
    }
    // O agendamento ficou intacto: nada foi adiado em silêncio.
    const ag = await query("select status, deferred_reason from public.system_update_schedules");
    expect(ag.rows[0]).toEqual({ status: "scheduled", deferred_reason: null });
  });

  it("um erro que NÃO é das duas cercas não é engolido", async () => {
    await agendar();
    // `status` do run fora do CHECK é impossível de dentro da função; provoca-se outro P0001
    // trocando o gatilho por um que levanta uma mensagem diferente, e desfaz no fim.
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(`
        create or replace function public.fn_extensions_guard_core_update()
        returns trigger language plpgsql as $$
        begin
          raise exception using errcode = 'P0001', message = 'outra_coisa';
        end $$`);
      await expect(despachar(c)).rejects.toMatchObject({ message: "outra_coisa" });
    } finally {
      await c.query("rollback");
      c.release();
    }
    expect(await contar("system_update_runs")).toBe(0);
  });
});
