import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * APAGAR NO FINANCEIRO EXIGE O MESMO PAPEL QUE ESCREVER.
 *
 * Nas 5 tabelas do financeiro, criar e alterar exigem papel (`manager` nas de
 * cadastro e no molde recorrente; `agent` no lançamento do caixa). O DELETE só
 * avalia o `USING` — nunca o `WITH CHECK` —, então a regra de papel precisa
 * estar no `USING` da policy de DELETE para valer também ao apagar.
 *
 * A prova é pelo COMPORTAMENTO, não pelo texto da policy: para cada tabela e
 * cada papel, uma linha nova é semeada como `postgres` e o usuário tenta
 * apagá-la como `authenticated` com o próprio JWT. Conectar como `postgres`
 * mediria nada (rolbypassrls = t).
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function dados(script: string): string[] {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres",
      "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  )
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.startsWith("R:"));
}

const ORG_A = "fdfdfdfd-de1e-4000-8000-0000000000aa";
const ORG_B = "fdfdfdfd-de1e-4000-8000-0000000000bb";
const CONTA_A = "fdfdfdfd-de1e-4000-8000-0000000000ca";

const PAPEIS = {
  viewer: "fdfdfdfd-de1e-4000-8000-0000000000a4",
  agent: "fdfdfdfd-de1e-4000-8000-0000000000a3",
  manager: "fdfdfdfd-de1e-4000-8000-0000000000a2",
  admin: "fdfdfdfd-de1e-4000-8000-0000000000a1",
  admin_de_outra_org: "fdfdfdfd-de1e-4000-8000-0000000000b1",
  plataforma_full: "fdfdfdfd-de1e-4000-8000-0000000000f1",
} as const;
type Papel = keyof typeof PAPEIS;

/** Como `postgres`: o INSERT de uma linha nova da tabela em ORG_A, devolvendo o id. */
const SEMENTE: Record<string, string> = {
  financial_accounts: `insert into public.financial_accounts (organization_id, name, is_active)
    values ('${ORG_A}', 'apagar ' || gen_random_uuid(), false) returning id`,
  payment_methods: `insert into public.payment_methods (organization_id, name, is_active)
    values ('${ORG_A}', 'apagar ' || gen_random_uuid(), false) returning id`,
  account_plans: `insert into public.account_plans (organization_id, name, direction, is_active)
    values ('${ORG_A}', 'apagar ' || gen_random_uuid(), 'in', false) returning id`,
  financial_entries: `insert into public.financial_entries (organization_id, account_id, direction, amount_cents)
    values ('${ORG_A}', '${CONTA_A}', 'in', 100) returning id`,
  recurring_entries: `insert into public.recurring_entries (organization_id, name, account_id, direction, amount_cents, day_of_month)
    values ('${ORG_A}', 'apagar', '${CONTA_A}', 'out', 100, 5) returning id`,
};

/** O papel mínimo do WITH CHECK de cada tabela — a régua que o DELETE tem de seguir. */
const PAPEL_DA_ESCRITA: Record<string, "agent" | "manager"> = {
  financial_accounts: "manager",
  payment_methods: "manager",
  account_plans: "manager",
  financial_entries: "agent",
  recurring_entries: "manager",
};

function podeEscrever(papel: Papel, minimo: "agent" | "manager"): boolean {
  if (papel === "plataforma_full") return true;
  if (papel === "admin_de_outra_org") return false;
  const ordem = ["viewer", "agent", "manager", "admin"];
  return ordem.indexOf(papel) >= ordem.indexOf(minimo);
}

beforeAll(() => {
  execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-f", "-"],
    {
      encoding: "utf8",
      input: `
        insert into auth.users (id, email)
          select id::uuid, 'fin-delete-' || papel || '@invariant.test'
            from (values ${Object.entries(PAPEIS).map(([p, id]) => `('${p}', '${id}')`).join(", ")}) v(papel, id)
        on conflict (id) do nothing;
        insert into public.organizations (id, slug, legal_name, display_name) values
          ('${ORG_A}', 'fin-delete-a', 'Fin Delete A', 'Fin Delete A'),
          ('${ORG_B}', 'fin-delete-b', 'Fin Delete B', 'Fin Delete B')
        on conflict (id) do nothing;
        insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
          ('${PAPEIS.admin}',   '${ORG_A}', 'admin',   now()),
          ('${PAPEIS.manager}', '${ORG_A}', 'manager', now()),
          ('${PAPEIS.agent}',   '${ORG_A}', 'agent',   now()),
          ('${PAPEIS.viewer}',  '${ORG_A}', 'viewer',  now()),
          ('${PAPEIS.admin_de_outra_org}', '${ORG_B}', 'admin', now())
        on conflict do nothing;
        delete from public.platform_admins where user_id = '${PAPEIS.plataforma_full}';
        insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason) values
          ('${PAPEIS.plataforma_full}', '${PAPEIS.plataforma_full}', 'full', false, 'invariante financeiro delete');
        insert into public.financial_accounts (id, organization_id, name)
          values ('${CONTA_A}', '${ORG_A}', 'conta das sondas') on conflict (id) do nothing;
      `,
    },
  );
});

/** Semeia uma linha, tenta apagá-la como o papel, e diz se ela sumiu. */
function apagou(tabela: string, papel: Papel): boolean {
  const [linha] = dados(`
    with s as (${SEMENTE[tabela]}) select set_config('sonda.id', id::text, false) from s;
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${PAPEIS[papel]}"}', false);
    delete from public.${tabela} where id = current_setting('sonda.id')::uuid;
    reset role;
    select 'R:' || (not exists (select 1 from public.${tabela} where id = current_setting('sonda.id')::uuid))::text;
  `);
  return linha === "R:true";
}

describe("financeiro — apagar exige o mesmo papel que escrever", () => {
  it("por tabela × papel, só apaga quem pode escrever", () => {
    const divergencias: string[] = [];
    for (const tabela of Object.keys(SEMENTE)) {
      for (const papel of Object.keys(PAPEIS) as Papel[]) {
        const esperado = podeEscrever(papel, PAPEL_DA_ESCRITA[tabela]!);
        const real = apagou(tabela, papel);
        if (real !== esperado) divergencias.push(`${tabela} × ${papel}: apagou=${real}, esperado=${esperado}`);
      }
    }
    expect(divergencias).toEqual([]);
  }, 120_000);
});
