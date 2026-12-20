/**
 * O vínculo da tarefa do CRM com o Google Tasks é exclusivo do servidor
 * (migration 9736, #5951).
 *
 * `crm_task_google_tasks` guarda o `google_task_id` remoto e a conexão Google
 * da pessoa responsável. É uma tabela tenant-aware (tem `organization_id`) e
 * NÃO tem policy: só o `service_role` lê e grava. Aqui se prova o molde de
 * `efeitos_da_entrada`: RLS ligada e zero policies; `anon` e `authenticated`
 * são recusados sem grant; mesmo com o SELECT reintroduzido, o JWT
 * `authenticated` de uma pessoa não lê NENHUMA linha — nem da própria
 * organização, nem da vizinha — porque RLS sem policy não devolve linha. O
 * controle positivo é o `service_role` enxergando os vínculos das duas
 * organizações, e as duas linhas semeadas existirem de fato.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const ORG_A = "97360000-0000-4000-8000-0000000000aa";
const ORG_B = "97360000-0000-4000-8000-0000000000bb";
const USER_A = "97360000-0000-4000-8000-0000000000a1";
const USER_B = "97360000-0000-4000-8000-0000000000b1";
const CONN_A = "97360000-0000-4000-8000-0000000000ca";
const CONN_B = "97360000-0000-4000-8000-0000000000cb";
const TASK_A = "97360000-0000-4000-8000-0000000000ea";
const TASK_B = "97360000-0000-4000-8000-0000000000eb";

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${USER_A}', 'tarefas-google-9736-a@invariant.test'),
      ('${USER_B}', 'tarefas-google-9736-b@invariant.test')
    on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'onda-9736-a', 'Onda 9736 A', 'Onda 9736 A'),
      ('${ORG_B}', 'onda-9736-b', 'Onda 9736 B', 'Onda 9736 B')
    on conflict (id) do nothing;

    insert into public.calendar_connections
      (id, organization_id, user_id, provider, account_email, status, last_sync_at)
    values
      ('${CONN_A}', '${ORG_A}', '${USER_A}', 'google_calendar', 'pessoa-9736-a@invariant.test', 'healthy', now()),
      ('${CONN_B}', '${ORG_B}', '${USER_B}', 'google_calendar', 'pessoa-9736-b@invariant.test', 'healthy', now())
    on conflict (id) do nothing;

    insert into public.crm_tasks (id, organization_id, title, status) values
      ('${TASK_A}', '${ORG_A}', 'Tarefa da organização A', 'pending'),
      ('${TASK_B}', '${ORG_B}', 'Tarefa da organização B', 'pending')
    on conflict (id) do nothing;

    insert into public.crm_task_google_tasks
      (organization_id, task_id, connection_id, task_list_id, google_task_id)
    values
      ('${ORG_A}', '${TASK_A}', '${CONN_A}', '@default', 'google-task-9736-a'),
      ('${ORG_B}', '${TASK_B}', '${CONN_B}', '@default', 'google-task-9736-b')
    on conflict (organization_id, task_id) do nothing;
  `);
});

describe("crm_task_google_tasks — vínculo só do servidor (migration 9736, #5951)", () => {
  it("RLS ligada e nenhuma policy", () => {
    const rls = sql(`
      select relrowsecurity
        from pg_class
       where oid = 'public.crm_task_google_tasks'::regclass;
    `);
    expect(rls).toBe("t");
    const policies = sql(`
      select count(*)
        from pg_policies
       where schemaname = 'public' and tablename = 'crm_task_google_tasks';
    `);
    expect(policies).toBe("0");
  });

  it("anon e authenticated são recusados sem GRANT (permission denied)", () => {
    expect(() =>
      sql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${USER_A}"}', false);
        select count(*) from public.crm_task_google_tasks;
      `),
    ).toThrow(/permission denied/);
    expect(() =>
      sql(`
        set role anon;
        select count(*) from public.crm_task_google_tasks;
      `),
    ).toThrow(/permission denied/);
  });

  it("com leitura reintroduzida, o JWT authenticated lê ZERO — da própria e da vizinha", () => {
    const linhas = sql(`
      begin;
      grant select on public.crm_task_google_tasks to authenticated;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${USER_A}"}', true);
      select 'propria=' || count(*) from public.crm_task_google_tasks where organization_id = '${ORG_A}';
      select 'vizinha=' || count(*) from public.crm_task_google_tasks where organization_id = '${ORG_B}';
      rollback;
    `)
      .split("\n")
      .filter((l) => l.startsWith("propria=") || l.startsWith("vizinha="));
    expect(linhas).toEqual(["propria=0", "vizinha=0"]);
  });

  it("service_role lê os vínculos das duas organizações (controle positivo)", () => {
    const total = sql(`
      set role service_role;
      select count(*) from public.crm_task_google_tasks
       where organization_id in ('${ORG_A}', '${ORG_B}');
    `)
      .split("\n")
      .at(-1);
    expect(total).toBe("2");
  });
});
