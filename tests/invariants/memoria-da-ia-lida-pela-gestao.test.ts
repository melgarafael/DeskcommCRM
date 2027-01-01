import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * 9803 — A MEMÓRIA DA IA É LIDA PELA GESTÃO.
 *
 * Medido com a sessão da pessoa (papel `authenticated` + claims), nunca como `postgres`,
 * que não passa pela RLS. Arquivo próprio porque o usuário semeado em
 * `rls-isolation.test.ts` é `agent`: aqui o isolamento entre organizações e o papel são
 * medidos juntos, cada recusa com o par que passa.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qtA", "-f", "-"],
    { input: script, encoding: "utf8" },
  ).trim();
}

const id = (n: number) => `98030000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG_A = id(1);
const ORG_B = id(2);
const PESSOAS = { admin: id(11), manager: id(12), agent: id(13), viewer: id(14) } as const;
const MANAGER_B = id(15);
const TABELAS = [
  "org_memory_entries", "org_memory_pointers", "org_memory_versions", "flywheel_distiller_proposals",
] as const;

/** Quantas linhas das duas organizações a pessoa lê, no formato `A|B`. */
function leitura(pessoa: string, tabela: string): string {
  return sql(`
    begin;
    set local role authenticated;
    set local request.jwt.claims = '{"sub":"${pessoa}","role":"authenticated"}';
    select count(*) filter (where organization_id = '${ORG_A}') || '|' ||
           count(*) filter (where organization_id = '${ORG_B}')
      from public.${tabela} where organization_id in ('${ORG_A}', '${ORG_B}');
    rollback;
  `);
}

beforeAll(() => {
  const usuarios = [...Object.values(PESSOAS), MANAGER_B];
  sql(`
    insert into auth.users (id, email) values
      ${usuarios.map((u) => `('${u}', 'memoria-${u.slice(-2)}@invariant.test')`).join(", ")}
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'memoria-9803-a', 'Memoria A', 'Memoria A'),
      ('${ORG_B}', 'memoria-9803-b', 'Memoria B', 'Memoria B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ${Object.entries(PESSOAS).map(([papel, u]) => `('${u}', '${ORG_A}', '${papel}', now())`).join(", ")},
      ('${MANAGER_B}', '${ORG_B}', 'manager', now())
      on conflict do nothing;
    insert into public.org_memory_versions (id, organization_id, version_number, content) values
      ('${id(21)}', '${ORG_A}', 1, 'documento A'), ('${id(22)}', '${ORG_B}', 1, 'documento B')
      on conflict do nothing;
    insert into public.org_memory_pointers (organization_id, version_id) values
      ('${ORG_A}', '${id(21)}'), ('${ORG_B}', '${id(22)}')
      on conflict do nothing;
    insert into public.org_memory_entries (id, organization_id, title, body, source, status) values
      ('${id(31)}', '${ORG_A}', 'anotação A', 'texto', 'agent', 'proposed'),
      ('${id(32)}', '${ORG_B}', 'anotação B', 'texto', 'agent', 'proposed')
      on conflict do nothing;
    insert into public.flywheel_distiller_proposals (id, organization_id, run_id, dataset, type, target, content, evidence) values
      ('${id(41)}', '${ORG_A}', '${id(51)}', 'teste', 'org_memory_entry', 'memoria', 'texto', '{}'),
      ('${id(42)}', '${ORG_B}', '${id(52)}', 'teste', 'org_memory_entry', 'memoria', 'texto', '{}')
      on conflict do nothing;
  `);
});

describe.each(TABELAS)("%s", (tabela) => {
  it.each(["admin", "manager"] as const)("%s lê a da própria organização, e só ela", (papel) => {
    expect(leitura(PESSOAS[papel], tabela)).toBe("1|0");
  });

  it("a gestão da outra organização lê a dela, e só ela", () => {
    expect(leitura(MANAGER_B, tabela)).toBe("0|1");
  });

  it.each(["agent", "viewer"] as const)("%s não lê", (papel) => {
    expect(leitura(PESSOAS[papel], tabela)).toBe("0|0");
  });

  it("o servidor lê as duas", () => {
    expect(sql(`begin; set local role service_role;
      select count(*) from public.${tabela} where organization_id in ('${ORG_A}', '${ORG_B}'); rollback;`)).toBe("2");
  });
});
