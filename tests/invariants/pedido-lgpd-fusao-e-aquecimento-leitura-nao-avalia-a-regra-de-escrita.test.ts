import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * O PEDIDO, O PEDIDO DE TITULAR, A FILA DE FUSÃO E O AQUECIMENTO DE CANAL
 * DEIXAM DE PAGAR A REGRA DE ESCRITA NA LEITURA (migration 9622, #5422, fatia 9).
 *
 * As policies de escrita destas quatro tabelas não declaravam `for`, logo eram
 * `for all`. `for all` vale também para SELECT, e as permissivas somam por OR:
 * todo `select` avaliava `fn_is_platform_admin_full()` — `security definer`, uma
 * vez por LINHA — antes do filtro da tela, para devolver zero linhas a quem lê
 * de fora da organização.
 *
 * Diferente da fatia 8, aqui a leitura NÃO perde a expressão: as quatro já têm
 * policy de SELECT própria, e o USING da `for all` é SUBCONJUNTO dela
 * (`fn_is_platform_admin_full()` exige `scope = 'full'`; a pura aceita qualquer
 * admin vivo). Logo `select OR all` ≡ `select` — a leitura preservada é a
 * policy de SELECT existente, intocada, e o teste mede isso LINHA A LINHA.
 * Criar uma policy de leitura nova com o texto da `for all` reintroduziria o
 * `_full` na leitura, e a sonda de contagem não iria a zero.
 *
 * O que fica preso aqui:
 *   1. nenhuma das 4 tem policy para ALL; a escrita é insert/update/delete com
 *      o nome que as cercas conferem preservado no UPDATE (`*_write`);
 *   2. o ALCANCE é idêntico por COMANDO, comparado LINHA A LINHA sobre as linhas
 *      semeadas — INSERT pelo WITH CHECK, UPDATE por USING+CHECK, DELETE pelo
 *      USING — contra a expressão antiga da `for all` somada às policies de
 *      apoio que já existiam (`support_write_*`);
 *   3. a CONTAGEM de chamadas ao helper da escrita, medida por coletor (não por
 *      relógio), é zero com o conserto e volta a crescer por linha com a
 *      `for all` de volta.
 *
 * ─── A SONDA, e por que ela é `orders` ───────────────────────────────────────
 *
 * Em `orders` a escrita é `org OR _full` e a leitura `org OR plataforma`: lida
 * de FORA da organização, os termos de organização são falsos e sobra `_full`
 * SOZINHO — sem o par `A OR (A AND B)` que o planner absorve.
 *
 * ─── Por que a comparação de alcance roda como `postgres` ────────────────────
 *
 * A comparação avalia o TEXTO das expressões sobre as linhas semeadas, então
 * roda sem RLS de propósito. A contagem usa `authenticated`.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

function dados(script: string): string[] {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      containerName,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
      "-f",
      "-",
    ],
    { input: script, encoding: "utf8" },
  )
    .split("\n")
    .map((l) => l.trimEnd())
    .filter(
      (l) =>
        l !== "" &&
        !/^(SET|RESET|BEGIN|COMMIT|ROLLBACK|DO|INSERT 0 \d+|UPDATE \d+|DELETE \d+)$/.test(l) &&
        !l.startsWith('{"sub"'),
    );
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

const ORG_A = "ffffffff-5422-9000-9000-0000000000aa";
const ORG_B = "ffffffff-5422-9000-9000-0000000000bb";
const ADMIN_A = "ffffffff-5422-9000-9000-0000000000a1";
const MANAGER_A = "ffffffff-5422-9000-9000-0000000000a2";
const AGENT_A = "ffffffff-5422-9000-9000-0000000000a3";
const VIEWER_A = "ffffffff-5422-9000-9000-0000000000a4";
const ADMIN_B = "ffffffff-5422-9000-9000-0000000000b1";
const FULL = "ffffffff-5422-9000-9000-0000000000f1";
const READONLY = "ffffffff-5422-9000-9000-0000000000f2";

const PAPEIS = [ADMIN_A, MANAGER_A, AGENT_A, VIEWER_A, ADMIN_B, FULL, READONLY];
/** 300 linhas: a chamada é por linha, e 300 não se confunde com ruído. */
const LINHAS = 300;

beforeAll(() => {
  dados(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',   'admin-5422i@invariant.test'),
      ('${MANAGER_A}', 'manager-5422i@invariant.test'),
      ('${AGENT_A}',   'agent-5422i@invariant.test'),
      ('${VIEWER_A}',  'viewer-5422i@invariant.test'),
      ('${ADMIN_B}',   'admin-b-5422i@invariant.test'),
      ('${FULL}',      'full-5422i@invariant.test'),
      ('${READONLY}',  'readonly-5422i@invariant.test')
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'org-5422i-a', 'Org 5422i A', 'Org 5422i A'),
      ('${ORG_B}', 'org-5422i-b', 'Org 5422i B', 'Org 5422i B')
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
      ('${FULL}',     '${FULL}', 'full',             false, 'invariante 5422i'),
      ('${READONLY}', '${FULL}', 'support_readonly', false, 'invariante 5422i');

    insert into public.orders (id, organization_id, external_id, external_provider, status, total_cents, ordered_at) values
      ('ffffffff-5422-9000-9000-000000000101', '${ORG_A}', 'i-a1', 'nuvemshop', 'paid', 1000, now()),
      ('ffffffff-5422-9000-9000-000000000102', '${ORG_A}', 'i-a2', 'nuvemshop', 'paid', 2000, now()),
      ('ffffffff-5422-9000-9000-000000000103', '${ORG_B}', 'i-b1', 'nuvemshop', 'paid', 3000, now())
    on conflict (id) do nothing;

    insert into public.lgpd_requests (id, organization_id, request_type, source, due_at) values
      ('ffffffff-5422-9000-9000-000000000201', '${ORG_A}', 'data_request', 'manual', now()),
      ('ffffffff-5422-9000-9000-000000000202', '${ORG_A}', 'redact',       'manual', now()),
      ('ffffffff-5422-9000-9000-000000000203', '${ORG_B}', 'data_request', 'manual', now())
    on conflict (id) do nothing;

    insert into public.merge_queue (id, organization_id, candidates, reason) values
      ('ffffffff-5422-9000-9000-000000000301', '${ORG_A}', array[gen_random_uuid(), gen_random_uuid()], 'inv a1'),
      ('ffffffff-5422-9000-9000-000000000302', '${ORG_A}', array[gen_random_uuid(), gen_random_uuid()], 'inv a2'),
      ('ffffffff-5422-9000-9000-000000000303', '${ORG_B}', array[gen_random_uuid(), gen_random_uuid()], 'inv b1')
    on conflict (id) do nothing;

    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values
      ('ffffffff-5422-9000-9000-0000000000c1', '${ORG_A}', 'inv-5422i-a', '\\x00'::bytea),
      ('ffffffff-5422-9000-9000-0000000000c2', '${ORG_B}', 'inv-5422i-b', '\\x00'::bytea)
    on conflict (id) do nothing;

    insert into public.channel_session_warmup (id, channel_session_id, organization_id, day) values
      ('ffffffff-5422-9000-9000-000000000401', 'ffffffff-5422-9000-9000-0000000000c1', '${ORG_A}', current_date - 1),
      ('ffffffff-5422-9000-9000-000000000402', 'ffffffff-5422-9000-9000-0000000000c1', '${ORG_A}', current_date - 2),
      ('ffffffff-5422-9000-9000-000000000403', 'ffffffff-5422-9000-9000-0000000000c2', '${ORG_B}', current_date - 1)
    on conflict (id) do nothing;

    delete from public.orders
     where organization_id = '${ORG_A}' and external_id like 'sonda5422i%';
    insert into public.orders (organization_id, external_id, external_provider, status, total_cents, ordered_at)
      select '${ORG_A}', 'sonda5422i' || g, 'nuvemshop', 'paid', 1000, now()
        from generate_series(1, ${LINHAS}) g;
  `);
});

interface Policy {
  readonly nome: string;
  readonly cmd: string;
  readonly usando: string;
  readonly check: string;
}

function policiesDa(tabela: string): Policy[] {
  const saida = dados(`
    select policyname || E'\\t' || cmd || E'\\t'
             || replace(coalesce(qual, ''), chr(10), ' ') || E'\\t'
             || replace(coalesce(with_check, ''), chr(10), ' ')
      from pg_policies
     where schemaname = 'public' and tablename = '${tabela}' and permissive = 'PERMISSIVE'
     order by policyname;
  `);
  return saida.map((linha) => {
    const [nome, cmd, usando, check] = linha.split("\t");
    // `noUncheckedIndexedAccess`: desestruturar índice de `string[]` dá `string |
    // undefined`, e `Policy.nome`/`Policy.cmd` são `string`. O psql sempre devolve
    // as duas colunas (são NOT NULL em `pg_policies`), então aqui não é para
    // "consertar o tipo": é guarda explícita com erro próprio — linha sem nome ou
    // sem cmd é instrumento quebrado, e a suíte tem de dizer isso, não comparar
    // policy vazia.
    if (!nome || !cmd) throw new Error(`pg_policies devolveu linha sem nome/cmd: ${linha}`);
    return { nome, cmd, usando: usando ?? "", check: check ?? "" };
  });
}

/** OR das permissivas de um comando, com a ponta que o comando usa. */
function orDe(ps: Policy[], cmds: string[], ponta: "usando" | "check"): string {
  const termos = ps
    .filter((p) => cmds.includes(p.cmd))
    .map((p) => (ponta === "check" ? p.check : p.usando))
    .filter((e) => e !== "")
    .map((e) => `coalesce((${e}), false)`);
  return termos.length === 0 ? "false" : `(${termos.join(" or ")})`;
}

/** OR de (USING AND WITH CHECK), que é como o UPDATE permissivo decide. */
function orDeUpdate(ps: Policy[]): string {
  const termos = ps
    .filter((p) => p.cmd === "UPDATE" || p.cmd === "ALL")
    .filter((p) => p.usando !== "" && p.check !== "")
    .map((p) => `coalesce(((${p.usando}) and (${p.check})), false)`);
  return termos.length === 0 ? "false" : `(${termos.join(" or ")})`;
}

/** A escrita de antes, por tabela — o USING/CHECK da `for all` que saiu. */
const ESCRITA_ANTIGA: Record<string, string> = {
  orders:
    "((organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin_full())",
  lgpd_requests:
    "(public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'admin'::text)))",
  merge_queue:
    "(public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'::text)))",
  channel_session_warmup:
    "((organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin_full())",
};

const LEITURA_SELECT: Record<string, string> = {
  orders: "orders_tenant_select",
  lgpd_requests: "lgpd_requests_admin_select",
  merge_queue: "merge_queue_manager_select",
  channel_session_warmup: "warmup_tenant_isolation_read",
};

/**
 * Os quatro pares (tabela, base do nome) da fatia. `as const` é o conserto do
 * vermelho desta família — o mesmo do #5455: sem ele o literal é `string[][]`, e
 * desestruturar índice de `string[]` com `noUncheckedIndexedAccess` dá `string |
 * undefined`, que não cabe em `tabela: string`. Tupla de tamanho fixo não tem
 * índice "talvez ausente", então a desestruturação continua `string`. O vitest
 * não vê isto (não typecheca); quem viu foi o `typecheck` do verify-parte (9).
 */
const PARES_DA_FATIA = [
  ["orders", "orders_tenant"],
  ["lgpd_requests", "lgpd_requests_admin"],
  ["merge_queue", "merge_queue_manager"],
  ["channel_session_warmup", "warmup_tenant_isolation"],
] as const;

const FATIA: ReadonlyArray<{
  tabela: string;
  nomes: { update: string; insert: string; delete: string };
}> = PARES_DA_FATIA.map(([tabela, base]) => ({
  tabela,
  nomes: { update: `${base}_write`, insert: `${base}_insert`, delete: `${base}_delete` },
}));

/**
 * Compara, sobre as linhas SEMEADAS de cada tabela, o que as policies VIVAS
 * decidem e o que as de antes decidiam — COMANDO a COMANDO. A leitura de antes
 * é a policy de SELECT **somada por OR** com a `for all`; a de agora é a mesma
 * SELECT. A escrita de antes é a `for all` somada às policies de apoio que já
 * existiam (`support_write_*`), que o conserto não toca.
 */
function divergenciasDeAlcance(): string[] {
  const ruins: string[] = [];
  for (const { tabela } of FATIA) {
    const ps = policiesDa(tabela);
    const antiga = ESCRITA_ANTIGA[tabela];
    const apoio = ps.filter((p) => p.nome.startsWith("support_write_"));
    const vivas = {
      SELECT: orDe(ps, ["SELECT"], "usando"),
      INSERT: orDe(ps, ["INSERT"], "check"),
      UPDATE: orDeUpdate(ps),
      DELETE: orDe(ps, ["DELETE"], "usando"),
    };
    const antes = {
      SELECT: `(${vivas.SELECT} or (${antiga}))`,
      INSERT: `((${orDe(apoio, ["INSERT"], "check")}) or (${antiga}))`,
      UPDATE: `((${orDeUpdate(apoio)}) or ((${antiga}) and (${antiga})))`,
      DELETE: `((${orDe(apoio, ["DELETE"], "usando")}) or (${antiga}))`,
    };
    const consulta = (usuario: string) => `
      do $$ begin perform set_config('request.jwt.claims', '{"sub":"${usuario}"}', false); end $$;
      select '${usuario}|' || id::text
        || '|' || coalesce((${vivas.SELECT}), false)::int || '|' || coalesce((${antes.SELECT}), false)::int
        || '|' || coalesce((${vivas.INSERT}), false)::int || '|' || coalesce((${antes.INSERT}), false)::int
        || '|' || coalesce((${vivas.UPDATE}), false)::int || '|' || coalesce((${antes.UPDATE}), false)::int
        || '|' || coalesce((${vivas.DELETE}), false)::int || '|' || coalesce((${antes.DELETE}), false)::int
        from public.${tabela};`;
    const linhas = dados(PAPEIS.map(consulta).join("\n"));
    if (linhas.length === 0) ruins.push(`${tabela}: nenhuma linha semeada (instrumento cego)`);
    for (const linha of linhas) {
      const [usuario, id, lv, la, i2, ia, u2, ua, d2, da] = linha.split("|");
      if (lv !== la) ruins.push(`${tabela} ${usuario} ${id}: SELECT vê ${lv}, antes via ${la}`);
      for (const [cmd, valor, antesDe] of [
        ["INSERT", i2, ia],
        ["UPDATE", u2, ua],
        ["DELETE", d2, da],
      ] as const) {
        if (valor !== antesDe)
          ruins.push(`${tabela} ${usuario} ${id} ${cmd}: ${valor} != ${antesDe}`);
      }
    }
  }
  return ruins;
}

/** Chamadas a um helper contadas pelo coletor — sem relógio no meio. */
function chamadasAposRodar(
  userId: string,
  consulta: string,
  funcao = "fn_is_platform_admin_full",
): number {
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
      Number(
        noBanco(
          `select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = '${funcao}';`,
        ),
      ),
    );
    if (maior > 0) break;
  }
  return maior;
}

describe("9622 — pedido, titular, fusão e aquecimento não pagam a regra de escrita na leitura", () => {
  it("nenhuma das 4 tem policy para ALL, e a escrita é insert/update/delete por comando", () => {
    const ruins: string[] = [];
    for (const { tabela, nomes } of FATIA) {
      const ps = policiesDa(tabela);
      if (ps.some((p) => p.cmd === "ALL")) ruins.push(`${tabela}: ainda tem policy para ALL`);
      for (const [cmd, nome] of [
        ["INSERT", nomes.insert],
        ["UPDATE", nomes.update],
        ["DELETE", nomes.delete],
      ] as const) {
        const n = ps.filter((p) => p.nome === nome && p.cmd === cmd).length;
        if (n !== 1) ruins.push(`${tabela}: ${nome} cmd=${cmd} -> ${n}`);
      }
      const leitura = ps.filter(
        (p) => p.nome === LEITURA_SELECT[tabela] && p.cmd === "SELECT",
      ).length;
      if (leitura !== 1)
        ruins.push(`${tabela}: a policy de SELECT ${LEITURA_SELECT[tabela]} sumiu (${leitura})`);
      for (const cmd of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        if (!ps.some((p) => p.cmd === cmd)) ruins.push(`${tabela}: sem policy de ${cmd}`);
      }
    }
    expect(ruins).toEqual([]);
  });

  it("alcance igual: para todo papel, cada linha e cada comando decide como antes", () => {
    expect(divergenciasDeAlcance()).toEqual([]);
  }, 120_000);

  it("a CONTAGEM de chamadas ao helper da escrita é zero na leitura (300 linhas, sem cronômetro)", () => {
    // De DENTRO da organização o `OR` da leitura curto-circuita; quem pagava o
    // termo de escrita é quem lê de FORA — a policy de leitura já disse não e a
    // `for all` ainda obrigava a avaliar a regra de escrita, linha a linha.
    expect(
      chamadasAposRodar(
        ADMIN_B,
        `select count(*) from public.orders where organization_id = '${ORG_A}';`,
      ),
    ).toBe(0);
  });

  it("SABOTAGEM: devolvida a for all em orders, o contador acusa uma chamada por linha", () => {
    // A `for all` de volta, numa transação, medida pelo MESMO instrumento do caso
    // anterior. `orders` lida de FORA da organização: a leitura é `org OR
    // plataforma`, a escrita `org OR _full`, então não há absorção possível.
    const ddl = `
      begin;
      drop policy orders_tenant_write on public.orders;
      create policy orders_tenant_write on public.orders
        for all using (
          organization_id in (select public.fn_user_org_ids())
            or public.fn_is_platform_admin_full()
        ) with check (
          organization_id in (select public.fn_user_org_ids())
            or public.fn_is_platform_admin_full()
        );
      set track_functions = 'all';
      select pg_stat_reset_single_function_counters(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ADMIN_B}"}', false);
      select 'L:' || count(*) from public.orders where organization_id = '${ORG_A}';
      select 'X:' || pg_stat_get_xact_function_calls(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      rollback;`;
    const saida = dados(ddl);
    // Nenhuma linha visível (a sonda é de fora), mas as 300 foram qualificadas.
    expect(saida.find((l) => l.startsWith("L:"))).toBe("L:0");
    const naTransacao = Number(saida.find((l) => l.startsWith("X:"))?.slice(2) ?? 0);
    let coletor = 0;
    for (let i = 0; i < 10; i++) {
      coletor = Math.max(
        coletor,
        Number(
          noBanco(
            `select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = 'fn_is_platform_admin_full';`,
          ),
        ),
      );
      if (coletor > 0) break;
    }
    expect(
      Math.max(naTransacao, coletor),
      `chamadas por linha com a for all de volta (xact=${naTransacao}, coletor=${coletor})`,
    ).toBeGreaterThanOrEqual(LINHAS);
  });
});
