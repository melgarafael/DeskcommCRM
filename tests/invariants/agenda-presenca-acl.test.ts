import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
});
const tenants = [0, 1].map(() => ({
  org: randomUUID(),
  manager: randomUUID(),
  agent: randomUUID(),
  viewer: randomUUID(),
}));
type Tenant = (typeof tenants)[number];

// Cada probe usa uma conexão/transação própria: uma negação real não contamina
// o positivo seguinte, e nenhum JWT vaza para outro papel no pool.
async function asRole(
  role: "anon" | "authenticated" | "service_role",
  user: string | null,
  query: string,
  values: unknown[] = [],
  aal = "aal1",
) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(`set local role ${role}`);
    await client.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ role, aal, ...(user ? { sub: user } : {}) }),
    ]);
    const result = await client.query(query, values);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
beforeAll(async () => {
  for (const tenant of tenants) {
    await pool.query(
      "insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'ACL agenda','ACL agenda')",
      [tenant.org],
    );
    for (const role of ["manager", "agent", "viewer"] as const) {
      const user = tenant[role];
      await pool.query("insert into auth.users(id,email) values($1,$2)", [
        user,
        `${user}@invariant.test`,
      ]);
      await pool.query(
        "insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,$3,now())",
        [user, tenant.org, role],
      );
    }
  }
});
afterAll(() => pool.end());

async function appointment(tenant: Tenant) {
  const contact = randomUUID(),
    id = randomUUID();
  await pool.query(
    "insert into contacts(id,organization_id,display_name) values($1,$2,'ACL presença')",
    [contact, tenant.org],
  );
  await pool.query(
    "insert into calendar_appointments(id,organization_id,contact_id,title,starts_at,ends_at,status) values($1,$2,$3,'ACL presença',now()-interval '2 hours',now()-interval '1 hour','confirmed')",
    [id, tenant.org, contact],
  );
  return id;
}
const changeQuery = "select fn_appointment_change($1,$2,1,$3) result";
const settingsQuery = "select fn_agenda_settings($1,$2) result";
const recoverQuery = "select fn_appointment_recover($1,$2) result";
const colegasQuery = "select fn_definir_colegas_podem_mexer_na_agenda($1,$2) result";

describe("agenda: superfícies humanas e recibo privado têm autorização comportamental", () => {
  it("MFA direto de presença exige prova do fator e preserva o caller service_role", async () => {
    const tenant = tenants[0]!;
    const args = [tenant.org, await appointment(tenant), { status: "no_show" }];
    await asRole("authenticated", tenant.agent, changeQuery, args);
    const id = await appointment(tenant), factor = randomUUID();
    const snapshot = async () => (await pool.query("select jsonb_build_object('appointment',(select to_jsonb(a) from calendar_appointments a where id=$1),'events',(select jsonb_agg(to_jsonb(e)) from event_log e where entity_id=$1),'notices',(select jsonb_agg(to_jsonb(n)) from agent_inbox_items n where ref_id=$1)) state", [id])).rows[0].state;
    await pool.query("insert into auth.mfa_factors(id,user_id,status,factor_type) values($1,$2,'verified','totp')", [factor, tenant.agent]);
    try {
      const before = await snapshot();
      await expect(asRole("authenticated", tenant.agent, changeQuery, [tenant.org, id, { status: "no_show" }], "aal1")).rejects.toMatchObject({ code: "42501" });
      expect(await snapshot()).toEqual(before);
      const allowed = await asRole("authenticated", tenant.agent, changeQuery, [tenant.org, id, { status: "no_show" }], "aal2");
      expect(allowed.rows[0].result).toMatchObject({ status: "no_show", outcome_user_id: tenant.agent, revision: 2 });
      const internal = await asRole("service_role", null, changeQuery, [tenant.org, await appointment(tenant), { status: "cancelled" }]);
      expect(internal.rows[0].result.status).toBe("cancelled");
    } finally { await pool.query("delete from auth.mfa_factors where id=$1", [factor]); }
  });

  it("MFA direto de settings distingue sem fator, fator aal1 e mesmo fator aal2", async () => {
    const tenant = tenants[0]!, factor = randomUUID();
    const config = { confirmation_delay_minutes: 17, unknown_protection_minutes: 130 };
    await asRole("authenticated", tenant.manager, settingsQuery, [tenant.org, config]);
    await pool.query("insert into auth.mfa_factors(id,user_id,status,factor_type) values($1,$2,'verified','totp')", [factor, tenant.manager]);
    const next = { confirmation_delay_minutes: 18, unknown_protection_minutes: 140 };
    try {
      const before = (await pool.query("select settings from organizations where id=$1", [tenant.org])).rows[0].settings;
      await expect(asRole("authenticated", tenant.manager, settingsQuery, [tenant.org, next], "aal1")).rejects.toMatchObject({ code: "42501" });
      expect((await pool.query("select settings from organizations where id=$1", [tenant.org])).rows[0].settings).toEqual(before);
      expect((await asRole("authenticated", tenant.manager, settingsQuery, [tenant.org, next], "aal2")).rows[0].result).toEqual(next);
      expect((await pool.query("select settings->'agenda' config from organizations where id=$1", [tenant.org])).rows[0].config).toEqual(next);
    } finally { await pool.query("delete from auth.mfa_factors where id=$1", [factor]); }
  });

  it("a opção da agenda dos colegas: manager da PRÓPRIA org com fator grava, e papéis, sessão sem prova e org vizinha não gravam", async () => {
    const a = tenants[0]!, b = tenants[1]!;
    const factor = randomUUID();
    await pool.query(
      "insert into auth.mfa_factors(id,user_id,status,factor_type) values($1,$2,'verified','totp')",
      [factor, a.manager],
    );
    try {
      const antes = (await pool.query("select settings from organizations where id=$1", [a.org]))
        .rows[0].settings;
      // Abaixo de manager: Atendente e Somente-leitura.
      await expect(
        asRole("authenticated", a.agent, colegasQuery, [a.org, false], "aal2"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        asRole("authenticated", a.viewer, colegasQuery, [a.org, false], "aal2"),
      ).rejects.toMatchObject({ code: "42501" });
      // A org VIZINHA: manager de A pedindo em nome de B.
      await expect(
        asRole("authenticated", a.manager, colegasQuery, [b.org, false], "aal2"),
      ).rejects.toMatchObject({ code: "42501" });
      // O mesmo manager, com fator verificado, numa sessão que NÃO provou o fator.
      await expect(
        asRole("authenticated", a.manager, colegasQuery, [a.org, false], "aal1"),
      ).rejects.toMatchObject({ code: "42501" });
      // Sem sessão nenhuma.
      await expect(asRole("anon", null, colegasQuery, [a.org, false])).rejects.toMatchObject({
        code: "42501",
      });
      // Nenhuma recusa escreveu: a configuração está intacta.
      expect(
        (await pool.query("select settings from organizations where id=$1", [a.org])).rows[0]
          .settings,
      ).toEqual(antes);
      // O positivo: manager da própria org, com o fator provado.
      expect(
        (await asRole("authenticated", a.manager, colegasQuery, [a.org, false], "aal2")).rows[0]
          .result,
      ).toEqual({ ligado: false, mudou: true });
      expect(
        (
          await pool.query(
            "select settings->>'colegas_podem_mexer_na_agenda' valor from organizations where id=$1",
            [a.org],
          )
        ).rows[0].valor,
      ).toBe("false");
      // A MESMA leitura que o núcleo e a rota usam enxerga o desligado.
      expect(
        (await pool.query("select fn_colegas_podem_mexer_na_agenda($1) v", [a.org])).rows[0].v,
      ).toBe(false);
      // Idempotente: pedir o que já está diz que não mudou — e não reescreve.
      expect(
        (await asRole("authenticated", a.manager, colegasQuery, [a.org, false], "aal2")).rows[0]
          .result,
      ).toEqual({ ligado: false, mudou: false });
    } finally {
      // O padrão da opção é LIGADA, e os outros casos deste arquivo dependem disso:
      // um `agent` cancelando compromisso de colega passa por esta opção.
      await pool.query(
        "update organizations set settings = coalesce(settings,'{}'::jsonb) || jsonb_build_object('colegas_podem_mexer_na_agenda', true) where id=$1",
        [a.org],
      );
      await pool.query("delete from auth.mfa_factors where id=$1", [factor]);
    }
  });

  it("⭐ por SETOR (#5304): quem está no setor marcado lê e mexe na agenda e nas tarefas do colega; quem está fora, não; setor de outra org não grava", async () => {
    const a = tenants[0]!, b = tenants[1]!;
    const factor = randomUUID(), semSetor = randomUUID();
    const setorA = randomUUID(), setorB = randomUUID();
    const contato = randomUUID(), compromisso = randomUUID(), tarefa = randomUUID();
    const regraQuery = "select fn_definir_regra_dos_colegas_na_agenda($1,$2,$3::uuid[]) result";
    const liberado = async (user: string) =>
      (await asRole("authenticated", user, "select fn_colegas_podem_mexer_na_agenda($1) v", [a.org])).rows[0].v;
    const vista = async (user: string) => ({
      compromisso: (await asRole("authenticated", user, "select count(*)::int n from calendar_appointments where id=$1", [compromisso])).rows[0].n,
      tarefa: (await asRole("authenticated", user, "select count(*)::int n from crm_tasks where id=$1", [tarefa])).rows[0].n,
      remarcou: (await asRole("authenticated", user, "update calendar_appointments set title='remarcado' where id=$1", [compromisso])).rowCount,
    });
    await pool.query("insert into auth.mfa_factors(id,user_id,status,factor_type) values($1,$2,'verified','totp')", [factor, a.manager]);
    await pool.query("insert into auth.users(id,email) values($1,$2)", [semSetor, `${semSetor}@invariant.test`]);
    await pool.query("insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'agent',now())", [semSetor, a.org]);
    await pool.query("insert into attendant_sectors(id,organization_id,name) values($1,$2,'Central'),($3,$4,'Vizinha')", [setorA, a.org, setorB, b.org]);
    await pool.query("insert into attendant_sector_members(organization_id,sector_id,user_id) values($1,$2,$3)", [a.org, setorA, a.agent]);
    // O compromisso e a tarefa são do GERENTE: nenhum dos dois atendentes é dono.
    await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'ACL setor')", [contato, a.org]);
    await pool.query(
      "insert into calendar_appointments(id,organization_id,contact_id,title,starts_at,ends_at,owner_user_id,status) values($1,$2,$3,'ACL setor',now()+interval '1 day',now()+interval '1 day 30 minutes',$4,'confirmed')",
      [compromisso, a.org, contato, a.manager],
    );
    await pool.query(
      "insert into crm_tasks(id,organization_id,title,status,assigned_to,created_by) values($1,$2,'ACL setor','pending',$3,$3)",
      [tarefa, a.org, a.manager],
    );
    try {
      // Setor da org VIZINHA não entra, e a recusa não escreve.
      const antes = (await pool.query("select settings from organizations where id=$1", [a.org])).rows[0].settings;
      await expect(
        asRole("authenticated", a.manager, regraQuery, [a.org, "setores", [setorB]], "aal2"),
      ).rejects.toMatchObject({ code: "22023" });
      // Atendente não grava a regra.
      await expect(
        asRole("authenticated", a.agent, regraQuery, [a.org, "setores", [setorA]], "aal2"),
      ).rejects.toMatchObject({ code: "42501" });
      expect((await pool.query("select settings from organizations where id=$1", [a.org])).rows[0].settings).toEqual(antes);

      expect(
        (await asRole("authenticated", a.manager, regraQuery, [a.org, "setores", [setorA]], "aal2")).rows[0].result,
      ).toMatchObject({ modo: "setores", setores: [setorA], mudou: true });

      // A régua única responde POR CHAMADOR.
      expect(await liberado(a.agent)).toBe(true);
      expect(await liberado(semSetor)).toBe(false);
      // E é ela que a RLS aplica, na leitura e na escrita, na agenda e nas tarefas.
      expect(await vista(a.agent)).toEqual({ compromisso: 1, tarefa: 1, remarcou: 1 });
      expect(await vista(semSetor)).toEqual({ compromisso: 0, tarefa: 0, remarcou: 0 });

      // A regra que a tela e a rota leem traz o setor de quem pede.
      expect(
        (await asRole("authenticated", a.agent, "select fn_regra_dos_colegas_na_agenda($1) r", [a.org])).rows[0].r,
      ).toEqual({ modo: "setores", setores: [setorA], setor: setorA, setores_do_ator: [setorA] });
      // Quem é de outra org não lê a regra (nem o setor de ninguém).
      await expect(
        asRole("authenticated", b.agent, "select fn_regra_dos_colegas_na_agenda($1) r", [a.org]),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await pool.query(
        "update organizations set settings = coalesce(settings,'{}'::jsonb) || jsonb_build_object('colegas_podem_mexer_na_agenda', true) where id=$1",
        [a.org],
      );
      await pool.query("delete from crm_tasks where id=$1", [tarefa]);
      await pool.query("delete from calendar_appointments where id=$1", [compromisso]);
      await pool.query("delete from attendant_sectors where id = any($1::uuid[])", [[setorA, setorB]]);
      await pool.query("delete from user_organizations where user_id=$1", [semSetor]);
      await pool.query("delete from auth.mfa_factors where id=$1", [factor]);
    }
  });

  it("⭐ por SETOR, pessoa em mais de um (#6434): basta um setor liberado, em qualquer ordem de vínculo; setor de outra org não conta", async () => {
    const a = tenants[0]!, b = tenants[1]!;
    const pessoa = randomUUID(), compromisso = randomUUID(), tarefa = randomUUID(), contato = randomUUID();
    // Ids em ordem conhecida: sem `order by`, o banco pode devolver primeiro o
    // vínculo mais antigo (tabela) ou o de menor id (índice da chave). As quatro
    // combinações abaixo cobrem os dois casos.
    const [menor, maior] = [randomUUID(), randomUUID()].sort() as [string, string];
    const vizinho = randomUUID();
    const definir = (valor: unknown) =>
      pool.query(
        "update organizations set settings = coalesce(settings,'{}'::jsonb) || jsonb_build_object('colegas_podem_mexer_na_agenda', $2::jsonb) where id=$1",
        [a.org, JSON.stringify(valor)],
      );
    const vincular = async (setores: string[]) => {
      await pool.query("delete from attendant_sector_members where organization_id=$1 and user_id=$2", [a.org, pessoa]);
      for (const setor of setores) {
        await pool.query("insert into attendant_sector_members(organization_id,sector_id,user_id) values($1,$2,$3)", [a.org, setor, pessoa]);
      }
    };
    const regra = async () =>
      (await asRole("authenticated", pessoa, "select fn_regra_dos_colegas_na_agenda($1) r", [a.org])).rows[0].r;
    // A função e as policies de leitura das duas tabelas, juntas: têm de concordar.
    const alcanca = async () => ({
      liberado: (await asRole("authenticated", pessoa, "select fn_colegas_podem_mexer_na_agenda($1) v", [a.org])).rows[0].v,
      compromisso: (await asRole("authenticated", pessoa, "select count(*)::int n from calendar_appointments where id=$1", [compromisso])).rows[0].n,
      tarefa: (await asRole("authenticated", pessoa, "select count(*)::int n from crm_tasks where id=$1", [tarefa])).rows[0].n,
    });
    const DENTRO = { liberado: true, compromisso: 1, tarefa: 1 };
    const FORA = { liberado: false, compromisso: 0, tarefa: 0 };

    await pool.query("insert into auth.users(id,email) values($1,$2)", [pessoa, `${pessoa}@invariant.test`]);
    await pool.query(
      "insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'agent',now()),($1,$3,'agent',now())",
      [pessoa, a.org, b.org],
    );
    await pool.query(
      "insert into attendant_sectors(id,organization_id,name) values($1,$3,'Setor menor'),($2,$3,'Setor maior'),($4,$5,'Setor vizinho')",
      [menor, maior, a.org, vizinho, b.org],
    );
    // A pessoa está também num setor da org B durante o teste inteiro.
    await pool.query("insert into attendant_sector_members(organization_id,sector_id,user_id) values($1,$2,$3)", [b.org, vizinho, pessoa]);
    await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'ACL dois setores')", [contato, a.org]);
    await pool.query(
      "insert into calendar_appointments(id,organization_id,contact_id,title,starts_at,ends_at,owner_user_id,status) values($1,$2,$3,'ACL dois setores',now()+interval '2 days',now()+interval '2 days 30 minutes',$4,'confirmed')",
      [compromisso, a.org, contato, a.manager],
    );
    await pool.query(
      "insert into crm_tasks(id,organization_id,title,status,assigned_to,created_by) values($1,$2,'ACL dois setores','pending',$3,$3)",
      [tarefa, a.org, a.manager],
    );
    try {
      for (const liberado of [menor, maior]) {
        const outro = liberado === menor ? maior : menor;
        await definir({ modo: "setores", setores: [liberado] });
        for (const ordem of [[menor, maior], [maior, menor]]) {
          await vincular(ordem);
          const caso = `liberado=${liberado === menor ? "menor" : "maior"}, primeiro vínculo=${ordem[0] === menor ? "menor" : "maior"}`;
          expect(await alcanca(), caso).toEqual(DENTRO);
          expect(await regra(), caso).toEqual({
            modo: "setores", setores: [liberado], setor: menor, setores_do_ator: [menor, maior],
          });
        }
        // Um setor só continua como sempre: o liberado passa, o outro não.
        await vincular([liberado]);
        expect(await alcanca()).toEqual(DENTRO);
        await vincular([outro]);
        expect(await alcanca()).toEqual(FORA);
      }

      // Sem setor nesta organização: fora, e a lista vem vazia.
      await vincular([]);
      expect(await alcanca()).toEqual(FORA);
      expect(await regra()).toEqual({ modo: "setores", setores: [maior], setor: null, setores_do_ator: [] });

      // O setor da org B não vale na A nem se o id dele estiver gravado na regra.
      await definir({ modo: "setores", setores: [vizinho] });
      expect(await alcanca()).toEqual(FORA);
      await vincular([menor, maior]);
      expect(await alcanca()).toEqual(FORA);

      // Nas outras duas posições o setor continua sem importar.
      await definir(false);
      expect(await alcanca()).toEqual(FORA);
      await vincular([]);
      await definir(true);
      expect(await alcanca()).toEqual(DENTRO);
    } finally {
      await definir(true);
      await pool.query("delete from crm_tasks where id=$1", [tarefa]);
      await pool.query("delete from calendar_appointments where id=$1", [compromisso]);
      await pool.query("delete from attendant_sectors where id = any($1::uuid[])", [[menor, maior, vizinho]]);
      await pool.query("delete from user_organizations where user_id=$1", [pessoa]);
    }
  });

  it("as duas funções da agenda dos colegas mantêm definer, search_path e grants (#6434)", async () => {
    const { rows } = await pool.query(
      `select p.proname, pg_get_function_identity_arguments(p.oid) args, pg_get_function_result(p.oid) retorno,
              p.prosecdef definer, p.provolatile volatil, p.proconfig config,
              has_function_privilege('anon', p.oid, 'execute') anon,
              has_function_privilege('authenticated', p.oid, 'execute') authenticated,
              has_function_privilege('service_role', p.oid, 'execute') service_role
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('fn_colegas_podem_mexer_na_agenda','fn_regra_dos_colegas_na_agenda')
        order by p.proname`,
    );
    const igual = {
      args: "p_org uuid", definer: true, volatil: "s", config: ["search_path=public"],
      anon: false, authenticated: true, service_role: true,
    };
    expect(rows).toEqual([
      { proname: "fn_colegas_podem_mexer_na_agenda", retorno: "boolean", ...igual },
      { proname: "fn_regra_dos_colegas_na_agenda", retorno: "jsonb", ...igual },
    ]);
  });

  it("a régua booleana responde false, sem lançar, para quem é de OUTRA org; a regra continua recusando com 42501 (migration 9654)", async () => {
    const a = tenants[0]!, b = tenants[1]!;
    // O helper mora dentro das policies de SELECT: lançar ali derrubaria a
    // leitura inteira se o AND do predicado fosse reordenado.
    expect(
      (await asRole("authenticated", a.agent, "select fn_colegas_podem_mexer_na_agenda($1) v", [b.org])).rows[0].v,
    ).toBe(false);
    // Controle positivo: na própria org (opção no padrão, ligada) responde true.
    expect(
      (await asRole("authenticated", a.agent, "select fn_colegas_podem_mexer_na_agenda($1) v", [a.org])).rows[0].v,
    ).toBe(true);
    // A recusa barulhenta segue onde protege o setor de quem pede.
    await expect(
      asRole("authenticated", a.agent, "select fn_regra_dos_colegas_na_agenda($1) r", [b.org]),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("RPC de presença exige JWT com papel e org próprios, nos dois sentidos A/B, e preserva autoria humana", async () => {
    for (const tenant of tenants) {
      const other = tenants.find((t) => t.org !== tenant.org)!;
      const id = await appointment(tenant);
      const args = [tenant.org, id, { status: "no_show", outcome_user_id: other.manager }];
      for (const user of [tenant.viewer, other.agent, other.manager]) {
        await expect(asRole("authenticated", user, changeQuery, args)).rejects.toMatchObject({
          code: "42501",
        });
      }
      await expect(asRole("anon", null, changeQuery, args)).rejects.toMatchObject({
        code: "42501",
      });
      expect(
        (
          await pool.query(
            "select status,revision,outcome_user_id from calendar_appointments where id=$1",
            [id],
          )
        ).rows[0],
      ).toEqual({ status: "confirmed", revision: "1", outcome_user_id: null });
      const result = (await asRole("authenticated", tenant.agent, changeQuery, args)).rows[0]
        .result;
      expect(result).toMatchObject({
        id,
        organization_id: tenant.org,
        status: "no_show",
        revision: 2,
        outcome_user_id: tenant.agent,
      });
      // Mesmo usuário autorizado não transforma id da outra org em entidade própria.
      await expect(
        asRole("authenticated", tenant.agent, changeQuery, [
          tenant.org,
          await appointment(other),
          { status: "no_show" },
        ]),
      ).rejects.toMatchObject({ code: "P0002" });
    }
  });

  it("RPC dos prazos aceita manager da própria org; agent/viewer, manager vizinho e anon não escrevem", async () => {
    for (const tenant of tenants) {
      const other = tenants.find((t) => t.org !== tenant.org)!;
      const config = { confirmation_delay_minutes: 15, unknown_protection_minutes: 120 };
      const before = (
        await pool.query("select settings from organizations where id=$1", [tenant.org])
      ).rows[0].settings;
      for (const user of [tenant.agent, tenant.viewer, other.manager]) {
        await expect(
          asRole("authenticated", user, settingsQuery, [tenant.org, config]),
        ).rejects.toMatchObject({ code: "42501" });
      }
      await expect(asRole("anon", null, settingsQuery, [tenant.org, config])).rejects.toMatchObject(
        { code: "42501" },
      );
      await expect(
        asRole("service_role", null, settingsQuery, [tenant.org, config]),
      ).rejects.toMatchObject({ code: "42501" });
      expect(
        (await pool.query("select settings from organizations where id=$1", [tenant.org])).rows[0]
          .settings,
      ).toEqual(before);
      expect(
        (await asRole("authenticated", tenant.manager, settingsQuery, [tenant.org, config])).rows[0]
          .result,
      ).toEqual(config);
      expect(
        (
          await pool.query("select settings->'agenda' agenda from organizations where id=$1", [
            tenant.org,
          ])
        ).rows[0].agenda,
      ).toEqual(config);
    }
  });

  it("recuperação service-only rejeita tupla cruzada A/B antes e depois do recibo; operação válida cria uma decisão própria", async () => {
    const sources: { org: string; id: string; event: string }[] = [];
    for (const tenant of tenants) {
      const id = await appointment(tenant);
      await asRole("authenticated", tenant.agent, changeQuery, [
        tenant.org,
        id,
        { status: "no_show" },
      ]);
      const event = (
        await pool.query(
          "select id from event_log where organization_id=$1 and entity_id=$2 and event_type='appointment.outcome_confirmed'",
          [tenant.org, id],
        )
      ).rows[0].id as string;
      sources.push({ org: tenant.org, id, event });
    }
    for (const source of sources) {
      const other = sources.find((s) => s.org !== source.org)!;
      for (const tenant of tenants) {
        await expect(
          asRole("authenticated", tenant.manager, recoverQuery, [source.org, source.event]),
        ).rejects.toMatchObject({ code: "42501" });
      }
      await expect(
        asRole("anon", null, recoverQuery, [source.org, source.event]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        asRole("service_role", null, recoverQuery, [other.org, source.event]),
      ).rejects.toMatchObject({ code: "P0002" });
      expect(
        (
          await pool.query(
            "select count(*)::int n from appointment_recovery_receipts where appointment_id=$1",
            [source.id],
          )
        ).rows[0].n,
      ).toBe(0);
      const result = (await asRole("service_role", null, recoverQuery, [source.org, source.event]))
        .rows[0].result;
      expect(result).toMatchObject({
        organization_id: source.org,
        appointment_id: source.id,
        appointment_revision: 2,
        source_event_id: source.event,
        result: "not_configured",
      });
      expect(
        (await asRole("service_role", null, recoverQuery, [source.org, source.event])).rows[0]
          .result,
      ).toEqual(result);
      await expect(
        asRole("service_role", null, recoverQuery, [other.org, source.event]),
      ).rejects.toMatchObject({ code: "P0002" });
      expect(
        (
          await asRole(
            "service_role",
            null,
            "select organization_id,appointment_id from appointment_recovery_receipts where organization_id=$1",
            [source.org],
          )
        ).rows,
      ).toEqual([{ organization_id: source.org, appointment_id: source.id }]);

      const writes = [
        [
          "insert into appointment_recovery_receipts(organization_id,appointment_id,appointment_revision,result) values($1,$2,999,'stale')",
          [source.org, source.id],
        ],
        [
          "update appointment_recovery_receipts set result='stale' where appointment_id=$1",
          [source.id],
        ],
        ["delete from appointment_recovery_receipts where appointment_id=$1", [source.id]],
        ["truncate appointment_recovery_receipts", []],
      ] as const;
      for (const [role, user] of [
        ["anon", null],
        ["authenticated", tenants[0]!.manager],
        ["authenticated", tenants[1]!.manager],
        ["service_role", null],
      ] as const) {
        if (role !== "service_role") {
          await expect(
            asRole(
              role,
              user,
              "select * from appointment_recovery_receipts where appointment_id=$1",
              [source.id],
            ),
          ).rejects.toMatchObject({ code: "42501" });
        }
        for (const [query, values] of writes) {
          await expect(asRole(role, user, query, [...values])).rejects.toMatchObject({
            code: "42501",
          });
        }
      }
      expect(
        (await asRole("service_role", null, recoverQuery, [source.org, source.event])).rows[0]
          .result,
      ).toEqual(result);
    }
    expect(
      (await pool.query("select count(*)::int n from appointment_recovery_receipts")).rows[0].n,
    ).toBe(2);
  });
});
