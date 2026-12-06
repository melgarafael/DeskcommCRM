import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * A LEITURA DO FINANCEIRO NÃO AVALIA A REGRA DE ESCRITA
 * (migration 9615, #5422, fatia 5).
 *
 * As policies de escrita de `financial_accounts`, `payment_methods`,
 * `account_plans`, `financial_entries` e `recurring_entries` não declaravam
 * `for`, logo eram `for all`. `for all` vale também para SELECT, e as
 * permissivas somam por OR: todo `select` dessas tabelas avaliava
 * `fn_is_platform_admin_full()` — `security definer` que não se expande e
 * depende da COLUNA, logo UMA CHAMADA POR LINHA — antes do filtro da tela. É o
 * defeito que a 0553 consertou em `catalog_products_write`, que a 9602
 * consertou nas 11 tabelas de IA, que a 9612 consertou nas 5 de campanha, que
 * a 9613 consertou nas 3 da agenda e que a 9614 consertou na ficha do cliente.
 *
 * O que o conserto não pode mudar fica preso aqui:
 *   1. nenhuma das 5 tem policy para ALL, e a escrita é insert/update/delete;
 *   2. o ALCANCE é idêntico por COMANDO, provado por COMPARAÇÃO das expressões
 *      sobre o mesmo universo de papéis e organizações — não por leitura do SQL;
 *   3. o número de chamadas ao helper, CONTADO (não cronometrado), é zero com o
 *      conserto e volta a crescer por linha com a `for all` de volta.
 *
 * Conectar como `postgres` mediria NADA (rolbypassrls = t): tudo roda como
 * `authenticated` com o JWT do usuário.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

/** Saída de dados do psql, sem as linhas de comando (`SET`, `BEGIN`, o JSON do claims…). */
function dados(script: string): string[] {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres",
      "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  )
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l !== "" && !/^(SET|RESET|BEGIN|COMMIT|ROLLBACK|DO|INSERT 0 \d+|UPDATE \d+|DELETE \d+)$/.test(l) && !l.startsWith('{"sub"'));
}

function comoUsuario(userId: string, script: string): string[] {
  return dados(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${script}
  `);
}

function noBanco(script: string): string {
  return dados(`reset role;\n${script}`).at(-1) ?? "";
}

/**
 * [tabela, papel do WITH CHECK da escrita, nomes das três policies por comando]
 * — a fatia da 9615. `manager` nas quatro de configuração do caixa; `agent` em
 * `financial_entries`, que é o lançamento e não a régua de quem configura.
 */
const FATIA: ReadonlyArray<readonly [string, string, { update: string; insert: string; delete: string }]> = [
  ["financial_accounts", "manager", {
    update: "tenant_isolation_financial_accounts_write",
    insert: "tenant_isolation_financial_accounts_insert",
    delete: "tenant_isolation_financial_accounts_delete",
  }],
  ["payment_methods", "manager", {
    update: "tenant_isolation_payment_methods_write",
    insert: "tenant_isolation_payment_methods_insert",
    delete: "tenant_isolation_payment_methods_delete",
  }],
  ["account_plans", "manager", {
    update: "tenant_isolation_account_plans_write",
    insert: "tenant_isolation_account_plans_insert",
    delete: "tenant_isolation_account_plans_delete",
  }],
  ["financial_entries", "agent", {
    update: "tenant_isolation_financial_entries_write",
    insert: "tenant_isolation_financial_entries_insert",
    delete: "tenant_isolation_financial_entries_delete",
  }],
  ["recurring_entries", "manager", {
    update: "tenant_isolation_recurring_entries_write",
    insert: "tenant_isolation_recurring_entries_insert",
    delete: "tenant_isolation_recurring_entries_delete",
  }],
];

/** O `USING` da LEITURA antes da 9615 — a policy de leitura não foi tocada. */
const LEITURA_ANTIGA =
  "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()";

/** O `USING` da escrita antes da 9615 — valia para UPDATE e DELETE do `for all`. */
const ESCRITA_USING_ANTIGA =
  "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin_full()";

/** O `WITH CHECK` da escrita antes da 9615 — decidia o INSERT e o segundo gate do UPDATE. */
function escritaCheckAntiga(papel: string): string {
  return `public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, '${papel}'))`;
}

const ORG_A = "eeeeeeee-5422-5000-8000-0000000000aa";
const ORG_B = "eeeeeeee-5422-5000-8000-0000000000bb";
const ADMIN_A = "eeeeeeee-5422-5000-8000-0000000000a1";
const MANAGER_A = "eeeeeeee-5422-5000-8000-0000000000a2";
const AGENT_A = "eeeeeeee-5422-5000-8000-0000000000a3";
const VIEWER_A = "eeeeeeee-5422-5000-8000-0000000000a4";
const ADMIN_B = "eeeeeeee-5422-5000-8000-0000000000b1";
const FULL = "eeeeeeee-5422-5000-8000-0000000000f1";
const READONLY = "eeeeeeee-5422-5000-8000-0000000000f2";
const CONTA_A = "eeeeeeee-5422-5000-8000-0000000000c1";

const PAPEIS = [ADMIN_A, MANAGER_A, AGENT_A, VIEWER_A, ADMIN_B, FULL, READONLY];
/** 300 linhas: a chamada é por linha, e 300 não se confunde com ruído de arredondamento. */
const LINHAS = 300;

beforeAll(() => {
  dados(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',   'financeiro5422-admin@invariant.test'),
      ('${MANAGER_A}', 'financeiro5422-manager@invariant.test'),
      ('${AGENT_A}',   'financeiro5422-agent@invariant.test'),
      ('${VIEWER_A}',  'financeiro5422-viewer@invariant.test'),
      ('${ADMIN_B}',   'financeiro5422-admin-b@invariant.test'),
      ('${FULL}',      'financeiro5422-full@invariant.test'),
      ('${READONLY}',  'financeiro5422-readonly@invariant.test')
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'financeiro-5422-a', 'Financeiro 5422 A', 'Financeiro 5422 A'),
      ('${ORG_B}', 'financeiro-5422-b', 'Financeiro 5422 B', 'Financeiro 5422 B')
    on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ADMIN_A}',   '${ORG_A}', 'admin',   now()),
      ('${MANAGER_A}', '${ORG_A}', 'manager', now()),
      ('${AGENT_A}',   '${ORG_A}', 'agent',   now()),
      ('${VIEWER_A}',  '${ORG_A}', 'viewer',  now()),
      ('${ADMIN_B}',   '${ORG_B}', 'admin',   now())
    on conflict do nothing;
    delete from public.platform_admins where user_id in ('${FULL}', '${READONLY}');
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason) values
      ('${FULL}',     '${FULL}', 'full',             false, 'invariante 5422e financeiro'),
      ('${READONLY}', '${FULL}', 'support_readonly', false, 'invariante 5422e financeiro');
    delete from public.financial_entries where organization_id in ('${ORG_A}', '${ORG_B}');
    delete from public.recurring_entries where organization_id in ('${ORG_A}', '${ORG_B}');
    delete from public.payment_methods where organization_id in ('${ORG_A}', '${ORG_B}');
    delete from public.account_plans where organization_id in ('${ORG_A}', '${ORG_B}');
    delete from public.financial_accounts where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into public.financial_accounts (id, organization_id, name)
      values ('${CONTA_A}', '${ORG_A}', 'Caixa 5422e');
    insert into public.financial_entries (organization_id, account_id, direction, amount_cents, description)
      select '${ORG_A}', '${CONTA_A}', 'in', 1000, 'sonda 5422e ' || g from generate_series(1, ${LINHAS}) g;
    insert into public.financial_entries (organization_id, account_id, direction, amount_cents, description)
      select '${ORG_A}', '${CONTA_A}', 'in', 2000, 'sonda 5422e da outra' from generate_series(1, 1);
  `);
});

/** `qual` e `with_check` vivos de cada comando da tabela. */
const CATALOGO = new Map<string, Record<string, { usando: string; check: string }>>();

function policiesVivas(tabela: string): Record<string, { usando: string; check: string }> {
  const guardado = CATALOGO.get(tabela);
  if (guardado) return guardado;
  const mapa: Record<string, { usando: string; check: string }> = {};
  for (const linha of dados(`
    select cmd || E'\\t' || replace(coalesce(qual, ''), chr(10), ' ')
             || E'\\t' || replace(coalesce(with_check, ''), chr(10), ' ')
      from pg_policies
     where schemaname = 'public' and tablename = '${tabela}' and permissive = 'PERMISSIVE';
  `)) {
    const [cmd, usando, check] = linha.split("\t");
    if (!cmd) continue;
    mapa[cmd] = { usando: usando ?? "", check: check ?? "" };
  }
  CATALOGO.set(tabela, mapa);
  return mapa;
}

/** A expressão que DECIDE o comando: INSERT só tem WITH CHECK; os outros têm USING (o UPDATE tem os dois). */
function decisao(tabela: string, cmd: string): string {
  const p = policiesVivas(tabela)[cmd];
  if (!p) throw new Error(`${tabela}: policy de ${cmd} não existe`);
  return cmd === "INSERT" ? p.check : p.usando;
}

/**
 * Compara, para o MESMO escopo de cada tabela da fatia, o que a policy VIVA
 * decide e o que as DUAS policies de antes decidiam — COMANDO a COMANDO, com a
 * mesma divisão que o `for all` fazia (INSERT pelo WITH CHECK, UPDATE por
 * USING+WITH CHECK, DELETE pelo USING). Desde a 9617 o DELETE segue a régua
 * de papel da escrita, logo é comparado com USING+WITH CHECK, como o UPDATE
 * (`financeiro-apagar-exige-o-papel-da-escrita` prova por comportamento). As expressões dependem só de
 * `organization_id`: o universo é todo escopo alcançável, avaliado nas duas
 * organizações, então a igualdade vale para toda linha, não só as semeadas. O
 * eixo "dono" das fatias anteriores não existe aqui — nenhuma das 5 policies
 * cita coluna de dono, e a igualdade é provada sobre o espaço inteiro de
 * `organization_id`.
 */
function divergenciasDeAlcance(): string[] {
  const ruins: string[] = [];
  for (const [tabela, papel] of FATIA) {
    const vivas = policiesVivas(tabela);
    const checkAntigo = escritaCheckAntiga(papel);
    if (vivas.ALL) ruins.push(`${tabela}: ainda tem policy para ALL`);
    if (!vivas.SELECT) ruins.push(`${tabela}: sem policy de SELECT`);
    for (const cmd of ["INSERT", "UPDATE", "DELETE"]) {
      const p = vivas[cmd];
      if (!p) { ruins.push(`${tabela}: sem policy de ${cmd}`); continue; }
      const expr = `${p.usando}${p.check}`;
      if (!/role_at_least|fn_is_platform_admin_full/.test(expr)) ruins.push(`${tabela}.${cmd}: não exige papel`);
    }
    const leitura = decisao(tabela, "SELECT");
    const ins = decisao(tabela, "INSERT");
    // UPDATE decide por USING **e** WITH CHECK — aqui as duas pontas da escrita
    // NÃO são a mesma expressão (o USING é mais largo), então somar só o USING
    // faria o teste passar por cima de uma perda de `manager`/`agent`.
    const updViva = vivas.UPDATE;
    const upd = updViva ? `(${updViva.usando}) and (${updViva.check})` : "false";
    const del = decisao(tabela, "DELETE");
    // Um processo por PAPEL (não por linha): cada `do` troca o JWT da sessão e a
    // linha devolve leitura + os três comandos, para o diff nomear quem divergiu.
    const consulta = (usuario: string) => `
      do $$ begin perform set_config('request.jwt.claims', '{"sub":"${usuario}"}', false); end $$;
      select '${usuario}|' || organization_id::text || '|' || ponto
        || '|' || (${leitura})::int
        || '|' || ((${LEITURA_ANTIGA}) or (${ESCRITA_USING_ANTIGA}))::int
        || '|' || (${ins})::int || '|' || (${checkAntigo})::int
        || '|' || (${upd})::int || '|' || ((${ESCRITA_USING_ANTIGA}) and (${checkAntigo}))::int
        || '|' || (${del})::int || '|' || ((${ESCRITA_USING_ANTIGA}) and (${checkAntigo}))::int
        from (values ('${ORG_A}'::uuid, 'propria'),
                     ('${ORG_B}'::uuid, 'alheia'))
               v(organization_id, ponto);`;
    const linhas = dados(`set role authenticated;\n${PAPEIS.map(consulta).join("\n")}`);
    for (const linha of linhas) {
      const [usuario, org, ponto, lv, la, i2, ia, u2, ua, d2, da] = linha.split("|");
      if (lv !== la) ruins.push(`${tabela} ${usuario} ${org} ${ponto}: SELECT vê ${lv}, antes via ${la}`);
      for (const [cmd, valor, antes] of [["INSERT", i2, ia], ["UPDATE", u2, ua], ["DELETE", d2, da]] as const) {
        if (valor !== antes) ruins.push(`${tabela} ${usuario} ${org} ${ponto} ${cmd}: ${valor} != ${antes}`);
      }
    }
  }
  return ruins;
}

/** Chamadas a um helper contadas pelo coletor — sem relógio no meio. */
function chamadasAposRodar(userId: string, consulta: string, funcao = "fn_role_at_least"): number {
  dados(`
    set track_functions = 'all';
    select pg_stat_reset_single_function_counters(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.proname = '${funcao}' and n.nspname = 'public';
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${consulta}
  `);
  let maior = 0;
  for (let i = 0; i < 10; i++) {
    maior = Math.max(
      maior,
      Number(noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = '${funcao}';`)),
    );
    if (maior > 0) break;
  }
  return maior;
}

describe("9615 — a leitura do financeiro não paga a regra de escrita", () => {
  it("nenhuma das 5 tem policy para ALL, e a escrita é insert/update/delete", () => {
    const ruins: string[] = [];
    for (const [tabela, , nomes] of FATIA) {
      if (policiesVivas(tabela).ALL) ruins.push(`${tabela}: ALL`);
      for (const [cmd, nome] of [["INSERT", nomes.insert], ["UPDATE", nomes.update], ["DELETE", nomes.delete]] as const) {
        const n = noBanco(
          `select count(*) from pg_policies where schemaname = 'public' and tablename = '${tabela}'
             and policyname = '${nome}' and cmd = '${cmd}';`,
        );
        if (n !== "1") ruins.push(`${tabela}: ${nome} cmd=${cmd} -> ${n}`);
      }
    }
    expect(ruins).toEqual([]);
  });

  it("o plano da contagem, como manager, não chama o helper da escrita", () => {
    for (const [tabela] of FATIA) {
      const plano = comoUsuario(
        MANAGER_A,
        `explain (costs off, verbose) select count(*) from public.${tabela} where organization_id = '${ORG_A}';`,
      ).join("\n");
      expect(plano, `${tabela}: plano sem RLS (controle positivo)`).toContain("fn_user_org_ids");
      expect(plano, `${tabela}: a leitura ainda paga o _full da escrita`).not.toContain("fn_is_platform_admin_full");
    }
  });

  it("alcance igual: para todo papel e toda organização, cada comando decide como antes", () => {
    expect(divergenciasDeAlcance()).toEqual([]);
  }, 120_000);

  it("a CONTAGEM de chamadas ao helper da escrita é zero na leitura (300 linhas, sem cronômetro)", () => {
    // De DENTRO da organização o `OR` da leitura curto-circuita; quem paga o termo
    // de escrita é quem lê de FORA — a policy de leitura já disse não e o `for all`
    // ainda obriga a avaliar a regra de escrita, linha a linha, para 0 resultados.
    // A sonda é `financial_entries`, onde a escrita é `leitura OR _full`: com
    // `leitura AND papel` o planner absorveria `A OR (A AND B)` e mediria nada.
    expect(
      chamadasAposRodar(ADMIN_B, `select count(*) from public.financial_entries where organization_id = '${ORG_A}';`, "fn_is_platform_admin_full"),
    ).toBe(0);
  });

  it("SABOTAGEM: devolvida a for all, o contador acusa uma chamada por linha", () => {
    // A `for all` de volta, numa transação, medida pelo MESMO instrumento do caso
    // anterior — um zero por instrumento quebrado não passaria aqui. A sonda é
    // `financial_entries` lida de FORA da organização: a leitura é `A or pure`, a
    // escrita `A or _full`, então não há absorção possível e `_full` roda por linha.
    const ddl = `
      begin;
      drop policy if exists tenant_isolation_financial_entries_write on public.financial_entries;
      create policy tenant_isolation_financial_entries_write on public.financial_entries
        for all using (
          organization_id in (select public.fn_user_org_ids())
            or public.fn_is_platform_admin_full()
        ) with check (
          public.fn_is_platform_admin_full()
          or (organization_id in (select public.fn_user_org_ids())
              and public.fn_role_at_least(organization_id, 'agent'))
        );
      set track_functions = 'all';
      select pg_stat_reset_single_function_counters(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ADMIN_B}"}', false);
      select 'L:' || count(*) from public.financial_entries where organization_id = '${ORG_A}';
      select 'X:' || pg_stat_get_xact_function_calls(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      commit;`;
    const saida = dados(ddl);
    // Nenhuma linha visível (a sonda é de fora), mas as 300 foram qualificadas.
    expect(saida.find((l) => l.startsWith("L:"))).toBe("L:0");
    const naTransacao = Number(saida.find((l) => l.startsWith("X:"))?.slice(2) ?? 0);
    let coletor = 0;
    for (let i = 0; i < 10; i++) {
      coletor = Math.max(
        coletor,
        Number(noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = 'fn_is_platform_admin_full';`)),
      );
      if (coletor > 0) break;
    }
    expect(
      Math.max(naTransacao, coletor),
      `chamadas por linha com a for all de volta (xact=${naTransacao}, coletor=${coletor})`,
    ).toBeGreaterThanOrEqual(LINHAS);
  });
});
