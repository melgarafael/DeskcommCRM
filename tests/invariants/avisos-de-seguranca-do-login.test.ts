import { beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

const ORG_A = "aaaaaaaa-9854-4000-8000-00000000000a";
const ORG_B = "aaaaaaaa-9854-4000-8000-00000000000b";
const ORG_C = "aaaaaaaa-9854-4000-8000-00000000000c";
const pessoa = (n: number) => `dddddddd-9854-4000-8000-00000000000${n}`;
const email = (n: number) => `p${n}-9854@invariant.test`;
const PESSOAS = [1, 2, 3, 4, 5, 6];

const falhar = (n: number, vezes: number, origem = "tela") =>
  sql(`select public.fn_registrar_falha_de_login('${email(n)}', '${origem}') from generate_series(1, ${vezes});`);
const contar = (tabela: string, onde: string) => Number(lastLine(sql(`select count(*) from public.${tabela} where ${onde};`)));
const eventos = (org: string, tipo: string) => contar("event_log", `organization_id = '${org}' and event_type = '${tipo}'`);

beforeEach(() => {
  sql(`
    delete from public.auth_falhas_de_login where user_id in (${PESSOAS.map((n) => `'${pessoa(n)}'`).join(",")});
    insert into public.organizations (id, legal_name, display_name, slug) values
      ('${ORG_A}', 'A 9854', 'A 9854', 'a-9854'), ('${ORG_B}', 'B 9854', 'B 9854', 'b-9854'), ('${ORG_C}', 'C 9854', 'C 9854', 'c-9854')
    on conflict (id) do nothing;
    insert into auth.users (id, email) values ${PESSOAS.map((n) => `('${pessoa(n)}', '${email(n)}')`).join(",")}
    on conflict (id) do nothing;
    delete from public.user_organizations where organization_id in ('${ORG_A}', '${ORG_B}', '${ORG_C}');
    insert into public.user_organizations (organization_id, user_id, role, accepted_at) values
      ${PESSOAS.map((n) => `('${ORG_A}', '${pessoa(n)}', 'admin', now())`).join(",")},
      ('${ORG_B}', '${pessoa(1)}', 'admin', now());
    insert into public.user_organizations (organization_id, user_id, role, accepted_at, revoked_at) values
      ('${ORG_C}', '${pessoa(1)}', 'admin', now(), now());
    delete from public.agent_inbox_items where organization_id in ('${ORG_A}', '${ORG_B}', '${ORG_C}');
    delete from public.event_log where organization_id in ('${ORG_A}', '${ORG_B}', '${ORG_C}');
  `);
});

describe("9854 — a conta trancada avisa quem administra", () => {
  it("um evento por organização em que o acesso está ativo, uma vez só", () => {
    falhar(1, 19);
    expect(eventos(ORG_A, "auth.login_trancado")).toBe(0);
    falhar(1, 5);
    expect(eventos(ORG_A, "auth.login_trancado")).toBe(1);
    expect(eventos(ORG_B, "auth.login_trancado")).toBe(1);
    expect(eventos(ORG_C, "auth.login_trancado")).toBe(0);
  });

  it("a tentativa direta no serviço de login também avisa", () => {
    falhar(2, 20, "servico");
    expect(eventos(ORG_A, "auth.login_trancado")).toBe(1);
  });

  it("destrancar resolve o aviso aberto daquela pessoa, em todas as organizações, e de mais ninguém", () => {
    falhar(1, 20);
    sql(`
      insert into public.agent_inbox_items (organization_id, kind, severity, title, status, ref_kind, ref_id, para_user_id)
      select uo.organization_id, 'conta_de_login_trancada', 'warn', 't', 'open', 'team_member', uo.id, uo.user_id
        from public.user_organizations uo where uo.organization_id in ('${ORG_A}', '${ORG_B}');
      delete from public.auth_falhas_de_login where user_id = '${pessoa(1)}';
    `);
    const abertos = (org: string) => contar("agent_inbox_items", `organization_id = '${org}' and status = 'open'`);
    expect(abertos(ORG_A)).toBe(PESSOAS.length - 1);
    expect(abertos(ORG_B)).toBe(0);
  });
});

describe("9854 — o pico de senhas erradas", () => {
  it("21 falhas em contas diferentes da mesma empresa avisam uma vez por hora", () => {
    for (const n of [1, 2, 3, 4]) falhar(n, 5);
    expect(eventos(ORG_A, "auth.pico_de_falhas_de_login")).toBe(0);
    falhar(5, 3);
    expect(eventos(ORG_A, "auth.pico_de_falhas_de_login")).toBe(1);
    expect(
      lastLine(sql(`select payload->>'falhas' || '/' || (payload->>'contas') from public.event_log
                     where organization_id = '${ORG_A}' and event_type = 'auth.pico_de_falhas_de_login';`)),
    ).toBe("21/5");
    expect(eventos(ORG_B, "auth.pico_de_falhas_de_login")).toBe(0);
  });

  it("a mesma falha vista pela tela e pelo serviço conta uma vez", () => {
    for (const n of [1, 2, 3]) {
      falhar(n, 5);
      falhar(n, 5, "servico");
    }
    expect(eventos(ORG_A, "auth.pico_de_falhas_de_login")).toBe(0);
  });

  it("falha antiga não entra na conta dos 10 minutos", () => {
    for (const n of [1, 2, 3, 4]) falhar(n, 5);
    sql(`update public.auth_falhas_de_login
            set falhas_na_tela = array(select x - interval '11 minutes' from unnest(falhas_na_tela) x)
          where user_id in ('${pessoa(1)}', '${pessoa(2)}');`);
    falhar(5, 5);
    expect(eventos(ORG_A, "auth.pico_de_falhas_de_login")).toBe(0);
  });
});

describe("9854 — quem alcança", () => {
  const como = (papel: string, comando: string) => {
    try {
      sql(`set role ${papel}; ${comando}`);
      return "passou";
    } catch (e) {
      return motivoDoErro(e);
    }
  };

  it.each(["anon", "authenticated"])("%s não lê os navegadores conhecidos", (papel) => {
    expect(como(papel, "select 1 from public.auth_dispositivos_conhecidos;")).toMatch(/permission denied/);
  });

  it("quem está logado não forja os eventos pela função pública", () => {
    for (const tipo of ["auth.login_trancado", "auth.pico_de_falhas_de_login"]) {
      expect(
        como(
          "authenticated",
          `select set_config('request.jwt.claims', '{"sub":"${pessoa(1)}","role":"authenticated"}', false);
           select public.emit_event('${tipo}', 'user', '${pessoa(1)}'::uuid, '{}'::jsonb, '{}'::jsonb, '${ORG_A}'::uuid);`,
        ),
      ).toMatch(/reserved_message_received/);
    }
  });
});
