import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * `auth.uid()` NAS POLICIES É AVALIADA UMA VEZ POR CONSULTA (migration 9517).
 *
 * Citada direto na expressão da policy, `auth.uid()` — STABLE, mas não
 * constante — é reavaliada em CADA linha candidata: lê `request.jwt.claims`,
 * extrai o `sub` e faz o cast para uuid de novo. Envolta numa subconsulta sem
 * correlação, `(select auth.uid())`, vira um InitPlan, calculado uma vez, e o
 * filtro por linha compara com um parâmetro. É o aviso `auth_rls_initplan` do
 * linter de performance do Supabase, que apontava 20 policies de `public`.
 *
 * Três provas, da mais larga para a mais funda:
 *
 *  1. CATÁLOGO — nenhuma policy de `public` cita `auth.uid()` fora de
 *     subconsulta. Varre tudo, então policy NOVA com o defeito também reprova.
 *     A régua é testada contra uma amostra de cada lado antes de ser usada
 *     (um regex que nunca casa devolveria zero e pareceria verde).
 *  2. AS 20 DA 9517 — existem todas, e nelas `fn_is_platform_admin()` /
 *     `fn_is_platform_admin_full()` (STABLE, sem argumento, SECURITY DEFINER —
 *     não se expandem) também estão em subconsulta.
 *  3. PLANO como `authenticated` — o filtro da varredura não traz a expansão de
 *     `auth.uid()` (`current_setting('request.jwt.claims'…)`); ela mora num
 *     InitPlan. Conectar como `postgres` mediria NADA (rolbypassrls = t).
 *
 * Sabotado antes do commit, duas vezes, com um `alter policy` no fim do
 * baseline:
 *
 *  · `push_subscriptions_own` com `auth.uid()` direto: 2 vermelhos — a
 *    varredura do catálogo e o plano de `push_subscriptions`. (A previsão era
 *    3; o caso das 20 não reprova porque só cobra o `fn_is_platform_admin*`,
 *    que essa policy não usa — a previsão estava errada, não o teste.)
 *  · `user_orgs_select` com `fn_is_platform_admin()` direto e `auth.uid()` em
 *    subconsulta: 1 vermelho, o previsto — o caso das 20.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    [
      "exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres",
      "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-",
    ],
    { input: script, encoding: "utf8" },
  ).trim();
}

function linhas(script: string): string[] {
  const saida = sql(script);
  return saida === "" ? [] : saida.split("\n");
}

function planoComoUsuario(userId: string, consulta: string): string {
  return sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    explain (costs off, verbose) ${consulta};
  `);
}

// `pg_policies` deparsa `(select auth.uid())` como `( SELECT auth.uid() AS uid)`.
// Fora de subconsulta = não precedida de `SELECT `.
const UID_SOLTA = String.raw`(?<!SELECT )auth\.uid\(\)`;
const ADMIN_SOLTO = String.raw`(?<!SELECT )fn_is_platform_admin(_full)?\(\)`;

const EXPR = `coalesce(qual, '') || ' ' || coalesce(with_check, '')`;

// As 20 que o lint `auth_rls_initplan` apontava (tabela.policy).
const AS_20 = [
  "attendant_availability.attendant_availability_delete",
  "attendant_availability.attendant_availability_insert",
  "attendant_availability.attendant_availability_update",
  "calendar_availability_exceptions.calendar_availability_exceptions_write",
  "calendar_connection_calendars.calendar_connection_calendars_select",
  "calendar_connections.calendar_connections_dono_ou_manager_read",
  "conversation_notes.conversation_notes_delete",
  "conversation_notes.conversation_notes_insert",
  "conversation_notes.conversation_notes_update",
  "conversation_participants.tenant_isolation_conversation_participants_select",
  "conversations.conversations_select",
  "crm_lead_activities.crm_lead_activities_select",
  "crm_lead_links.crm_lead_links_select",
  "crm_leads.crm_leads_select",
  "message_templates.message_templates_select",
  "message_templates.message_templates_write",
  "messages.message_participant_reply_is_not_history_update",
  "organization_extensions.tenant_isolation_organization_extensions_select",
  "push_subscriptions.push_subscriptions_own",
  "user_organizations.user_orgs_select",
];

const USUARIO = "dddddddd-9517-4000-8000-0000000000a1";

describe("RLS — auth.uid() uma vez por consulta", () => {
  it("a régua separa chamada solta de chamada em subconsulta", () => {
    // Guarda de vacuidade do instrumento: sem ela, um regex quebrado devolve
    // zero ofensores e o caso seguinte passa sem medir nada.
    const r = linhas(`
      select 'user_id = auth.uid()' ~ '${UID_SOLTA}',
             'user_id = ( SELECT auth.uid() AS uid)' ~ '${UID_SOLTA}',
             'fn_is_platform_admin_full() OR x' ~ '${ADMIN_SOLTO}',
             '( SELECT fn_is_platform_admin() AS fn_is_platform_admin)' ~ '${ADMIN_SOLTO}';
    `);
    expect(r).toEqual(["t|f|t|f"]);

    // E o universo não é vazio: há policies citando auth.uid() para varrer.
    const comUid = Number(
      sql(`select count(*) from pg_policies
            where schemaname = 'public' and ${EXPR} like '%auth.uid()%';`),
    );
    expect(comUid).toBeGreaterThanOrEqual(AS_20.length);
  });

  it("nenhuma policy de public cita auth.uid() fora de subconsulta", () => {
    const ofensoras = linhas(`
      select tablename || '.' || policyname from pg_policies
       where schemaname = 'public' and ${EXPR} ~ '${UID_SOLTA}'
       order by 1;
    `);
    expect(ofensoras).toEqual([]);
  });

  it("as 20 da 9517 existem e nelas o fn_is_platform_admin* também está em subconsulta", () => {
    const lista = AS_20.map((p) => `'${p}'`).join(", ");
    const existentes = linhas(`
      select tablename || '.' || policyname from pg_policies
       where schemaname = 'public' and tablename || '.' || policyname in (${lista})
       order by 1;
    `);
    expect(existentes).toEqual([...AS_20].sort());

    const comAdminSolto = linhas(`
      select tablename || '.' || policyname from pg_policies
       where schemaname = 'public' and tablename || '.' || policyname in (${lista})
         and ${EXPR} ~ '${ADMIN_SOLTO}'
       order by 1;
    `);
    expect(comAdminSolto).toEqual([]);
  });

  // O stub de `auth.uid()` do harness (como a função do Supabase) é SQL e se
  // expande no plano: solta, a expansão aparece no Filter da varredura; em
  // subconsulta, num InitPlan, e o Filter compara com um parâmetro.
  it.each([
    ["push_subscriptions", "select count(*) from public.push_subscriptions"],
    ["crm_leads", "select count(*) from public.crm_leads"],
    ["conversations", "select count(*) from public.conversations"],
    ["user_organizations", "select count(*) from public.user_organizations"],
  ])("o plano de %s como authenticated lê o usuário num InitPlan, não por linha", (_t, consulta) => {
    const plano = planoComoUsuario(USUARIO, consulta);

    const filtros = plano.split("\n").filter((l) => /^\s*Filter:/.test(l));
    expect(filtros.length, `plano sem Filter:\n${plano}`).toBeGreaterThan(0);
    for (const f of filtros) {
      expect(f, `auth.uid() por linha:\n${plano}`).not.toMatch(/request\.jwt\.claim/);
    }

    expect(plano, `sem InitPlan que leia o usuário:\n${plano}`).toMatch(
      /InitPlan[^\n]*\n\s*->\s*Result\n\s*Output:[^\n]*request\.jwt\.claim/,
    );
  });
});
