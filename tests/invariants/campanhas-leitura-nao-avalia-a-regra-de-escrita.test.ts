import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * A LEITURA DAS TABELAS DE CAMPANHA NÃO AVALIA A REGRA DE ESCRITA (migration 9612, #5422).
 *
 * As `campaign*_write` eram `for all`. `for all` vale também para SELECT, e as
 * permissivas somam por OR: todo `select` avaliava
 * `fn_role_at_least(organization_id, 'manager')` — `security definer` que não se
 * expande e depende da COLUNA, logo uma chamada por linha da organização — antes
 * do filtro da tela. É o defeito que a 0553 consertou em `catalog_products_write`
 * e que a 9602 consertou nas 11 tabelas de IA; aqui são as 5 de campanha.
 *
 * O que o conserto não pode mudar fica preso aqui:
 *   1. nenhuma regra que vale para SELECT chama `fn_role_at_least` (o plano);
 *   2. o ALCANCE é idêntico por comando, provado por COMPARAÇÃO das expressões
 *      sobre o mesmo universo de linhas — não por leitura do SQL;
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
    .filter((l) => l !== "" && !/^(SET|RESET|BEGIN|COMMIT|ROLLBACK|DO|INSERT 0 \d+)$/.test(l) && !l.startsWith('{"sub"'));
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

/** [tabela, prefixo das policies] — a fatia da 9612. */
const FATIA: ReadonlyArray<readonly [string, string]> = [
  ["campaigns", "campaigns"],
  ["campaign_recipients", "campaign_recipients"],
  ["campaign_templates", "campaign_templates"],
  ["campaign_suppressions", "campaign_suppressions"],
  ["campaign_channel_sessions", "campaign_channel_sessions"],
];

/** O `USING` da LEITURA antes da 9612 — a policy de leitura não foi tocada. */
const LEITURA_ANTIGA: Record<string, string> = {
  campaigns: "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
  campaign_recipients: "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
  campaign_templates: "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
  campaign_suppressions: "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
  campaign_channel_sessions: "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
};

/** O `USING`/`WITH CHECK` da escrita antes da 9612 — era UM, valendo para os quatro comandos. */
const ESCRITA_ANTIGA: Record<string, string> = {
  campaigns:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
  campaign_recipients:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
  campaign_templates:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
  campaign_suppressions:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
  campaign_channel_sessions:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
};

const ORG_A = "eeeeeeee-5422-4000-8000-0000000000aa";
const ORG_B = "eeeeeeee-5422-4000-8000-0000000000bb";
const ADMIN_A = "eeeeeeee-5422-4000-8000-0000000000a1";
const MANAGER_A = "eeeeeeee-5422-4000-8000-0000000000a2";
const AGENT_A = "eeeeeeee-5422-4000-8000-0000000000a3";
const VIEWER_A = "eeeeeeee-5422-4000-8000-0000000000a4";
const ADMIN_B = "eeeeeeee-5422-4000-8000-0000000000b1";
const FULL = "eeeeeeee-5422-4000-8000-0000000000f1";
const READONLY = "eeeeeeee-5422-4000-8000-0000000000f2";

const PAPEIS = [ADMIN_A, MANAGER_A, AGENT_A, VIEWER_A, ADMIN_B, FULL, READONLY];
/** 300 linhas: a chamada é por linha, e 300 não se confunde com ruído de arredondamento. */
const LINHAS = 300;

beforeAll(() => {
  dados(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',   'camp5422-admin@invariant.test'),
      ('${MANAGER_A}', 'camp5422-manager@invariant.test'),
      ('${AGENT_A}',   'camp5422-agent@invariant.test'),
      ('${VIEWER_A}',  'camp5422-viewer@invariant.test'),
      ('${ADMIN_B}',   'camp5422-admin-b@invariant.test'),
      ('${FULL}',      'camp5422-full@invariant.test'),
      ('${READONLY}',  'camp5422-readonly@invariant.test')
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'camp-5422-a', 'Campanha 5422 A', 'Campanha 5422 A'),
      ('${ORG_B}', 'camp-5422-b', 'Campanha 5422 B', 'Campanha 5422 B')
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
      ('${FULL}',     '${FULL}', 'full',             false, 'invariante 5422 campanhas'),
      ('${READONLY}', '${FULL}', 'support_readonly', false, 'invariante 5422 campanhas');
    delete from public.campaign_templates where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into public.campaign_templates (organization_id, name, body)
      select '${ORG_A}', 'sonda 5422 ' || g, 'x' from generate_series(1, ${LINHAS}) g;
    insert into public.campaign_templates (organization_id, name, body)
      values ('${ORG_B}', 'sonda 5422 da outra', 'x');
  `);
});

/** `qual` e `with_check` vivos de cada comando da tabela. */
const CATALOGO = new Map<string, Record<string, { usando: string; check: string }>>();

function policiesVivas(tabela: string): Record<string, { usando: string; check: string }> {
  const guardado = CATALOGO.get(tabela);
  if (guardado) return guardado;
  const mapa: Record<string, { usando: string; check: string }> = {};
  for (const linha of dados(`
    select cmd || E'\t' || replace(coalesce(qual, ''), chr(10), ' ')
             || E'\t' || replace(coalesce(with_check, ''), chr(10), ' ')
      from pg_policies
     where schemaname = 'public' and tablename = '${tabela}' and permissive = 'PERMISSIVE';
  `)) {
    const [cmd, usando, check] = linha.split("\t");
    if (cmd === undefined) continue;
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
 * Compara, para a MESMA linha de cada tabela da fatia, o que a policy VIVA
 * decide e o que as DUAS policies de antes decidiam. O universo é
 * `organization_id` — a única coluna citada nas expressões —, então a
 * igualdade vale para toda linha, não só para as semeadas.
 */
function divergenciasDeAlcance(): string[] {
  const ruins: string[] = [];
  for (const [tabela] of FATIA) {
    const vivas = policiesVivas(tabela);
    if (vivas.ALL) ruins.push(`${tabela}: ainda tem policy para ALL`);
    if (!vivas.SELECT) ruins.push(`${tabela}: sem policy de SELECT`);
    for (const cmd of ["INSERT", "UPDATE", "DELETE"]) {
      const p = vivas[cmd];
      if (!p) { ruins.push(`${tabela}: sem policy de ${cmd}`); continue; }
      if (!`${p.usando}${p.check}`.includes("role_at_least")) ruins.push(`${tabela}.${cmd}: não exige papel`);
    }
    const leitura = decisao(tabela, "SELECT");
    const ins = decisao(tabela, "INSERT");
    const upd = decisao(tabela, "UPDATE");
    const del = decisao(tabela, "DELETE");
    // Um processo por TABELA, não por papel: cada `do` troca o JWT da sessão e a
    // linha devolve papel + organização para o diff nomear quem divergiu.
    const consulta = (papel: string) => `
      do $$ begin perform set_config('request.jwt.claims', '{"sub":"${papel}"}', false); end $$;
      select '${papel}|' || organization_id::text
        || '|' || (${leitura})::int
        || '|' || ((${LEITURA_ANTIGA[tabela]}) or (${ESCRITA_ANTIGA[tabela]}))::int
        || '|' || (${ins})::int || '|' || (${upd})::int || '|' || (${del})::int
        || '|' || (${ESCRITA_ANTIGA[tabela]})::int
        from (values ('${ORG_A}'::uuid), ('${ORG_B}'::uuid)) v(organization_id);`;
    const linhas = dados(`set role authenticated;\n${PAPEIS.map(consulta).join("\n")}`);
    for (const linha of linhas) {
      const [papel, org, leituraViva, leituraAntiga, i2, u2, d2, escritaAntiga] = linha.split("|");
      if (leituraViva !== leituraAntiga) {
        ruins.push(`${tabela} ${papel} ${org}: SELECT vê ${leituraViva}, antes via ${leituraAntiga}`);
      }
      for (const [cmd, valor] of [["INSERT", i2], ["UPDATE", u2], ["DELETE", d2]] as const) {
        if (valor !== escritaAntiga) ruins.push(`${tabela} ${papel} ${org} ${cmd}: ${valor} != ${escritaAntiga}`);
      }
    }
  }
  return ruins;
}

/** Chamadas a `fn_role_at_least` contadas pelo coletor — sem relógio no meio. */
function chamadasAposRodar(userId: string, consulta: string): number {
  dados(`
    set track_functions = 'all';
    select pg_stat_reset_single_function_counters(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.proname = 'fn_role_at_least' and n.nspname = 'public';
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${consulta}
  `);
  let maior = 0;
  for (let i = 0; i < 10; i++) {
    maior = Math.max(
      maior,
      Number(noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = 'fn_role_at_least';`)),
    );
    if (maior > 0) break;
  }
  return maior;
}

describe("9612 — a leitura das tabelas de campanha não paga a regra de escrita", () => {
  it("nenhuma das 5 tem policy para ALL, e a escrita é insert/update/delete", () => {
    const ruins: string[] = [];
    for (const [tabela, prefixo] of FATIA) {
      if (policiesVivas(tabela).ALL) ruins.push(`${tabela}: ALL`);
      for (const [cmd, nome] of [["INSERT", "_insert"], ["UPDATE", "_write"], ["DELETE", "_delete"]] as const) {
        const n = noBanco(
          `select count(*) from pg_policies where schemaname = 'public' and tablename = '${tabela}'
             and policyname = '${prefixo}${nome}' and cmd = '${cmd}';`,
        );
        if (n !== "1") ruins.push(`${tabela}: ${prefixo}${nome} cmd=${cmd} -> ${n}`);
      }
    }
    expect(ruins).toEqual([]);
  });

  it("o plano da contagem, como manager, não chama fn_role_at_least nem o _full", () => {
    for (const [tabela] of FATIA) {
      const plano = comoUsuario(
        MANAGER_A,
        `explain (costs off, verbose) select count(*) from public.${tabela} where organization_id = '${ORG_A}';`,
      ).join("\n");
      expect(plano, `${tabela}: plano sem RLS (controle positivo)`).toContain("fn_user_org_ids");
      // Por LINHA, não por organização: a leitura de `campaign_recipients` confere o papel uma vez
      // por organização da pessoa (9834), e isso não cresce com a tabela.
      expect(plano, `${tabela}: a leitura ainda paga o helper`).not.toMatch(/fn_role_at_least\((\w+\.)?organization_id/);
      expect(plano, `${tabela}: a leitura ainda paga o _full`).not.toContain("fn_is_platform_admin_full");
    }
  });

  it("alcance igual: para todo papel e toda organização, SELECT e escrita decidem como antes", () => {
    expect(divergenciasDeAlcance()).toEqual([]);
  }, 120_000);

  it("a CONTAGEM de chamadas ao helper é zero na leitura (300 linhas, sem cronômetro)", () => {
    expect(
      chamadasAposRodar(MANAGER_A, `select count(*) from public.campaign_templates where organization_id = '${ORG_A}';`),
    ).toBe(0);
  });

  it("SABOTAGEM: devolvida a for all, o contador acusa uma chamada por linha", () => {
    // A `for all` de volta, numa transação, medida pelo MESMO instrumento do caso
    // anterior — um zero por instrumento quebrado não passaria aqui.
    const ddl = `
      begin;
      drop policy if exists campaign_templates_write on public.campaign_templates;
      create policy campaign_templates_write on public.campaign_templates
        for all using (
          public.fn_is_platform_admin_full()
          or ((organization_id in (select public.fn_user_org_ids()))
              and public.fn_role_at_least(organization_id, 'manager'))
        ) with check (
          public.fn_is_platform_admin_full()
          or ((organization_id in (select public.fn_user_org_ids()))
              and public.fn_role_at_least(organization_id, 'manager'))
        );
      set track_functions = 'all';
      select pg_stat_reset_single_function_counters(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_role_at_least' and n.nspname = 'public';
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${MANAGER_A}"}', false);
      select count(*) from public.campaign_templates where organization_id = '${ORG_A}';
      commit;`;
    const contagem = dados(ddl).filter((l) => /^\d+$/.test(l)).at(-1);
    expect(contagem).toBe(String(LINHAS));
    const chamadas = Number(
      noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = 'fn_role_at_least';`),
    );
    expect(chamadas).toBeGreaterThanOrEqual(LINHAS);
  });
});
