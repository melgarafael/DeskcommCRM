import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * A LEITURA DOS CONTATOS E DA ORGANIZAÇÃO NÃO AVALIA A REGRA DE ESCRITA
 * (migration 9614, #5422, fatia 4).
 *
 * As policies de escrita de `contacts`, `contact_phones`, `contact_identities`,
 * `organizations` e `team_invites` não declaravam `for`, logo eram `for all`.
 * `for all` vale também para SELECT, e as permissivas somam por OR: todo
 * `select` dessas tabelas avaliava `fn_role_at_least(organization_id, ...)`
 * (em `contact_phones`/`contact_identities`) ou `fn_is_platform_admin_full()`
 * — `security definer` que não se expande e depende da COLUNA, logo UMA CHAMADA
 * POR LINHA — antes do filtro da tela. É o defeito que a 0553 consertou em
 * `catalog_products_write`, que a 9602 consertou nas 11 tabelas de IA, que a
 * 9612 consertou nas 5 de campanha e que a 9613 consertou nas 3 da agenda;
 * aqui são as 5 da ficha e do tenant.
 *
 * O que o conserto não pode mudar fica preso aqui:
 *   1. nenhuma regra que vale para SELECT chama o helper de escrita (o plano);
 *   2. o ALCANCE é idêntico por comando, provado por COMPARAÇÃO das expressões
 *      sobre o mesmo universo de linhas — não por leitura do SQL;
 *   3. o número de chamadas ao helper, CONTADO (não cronometrado), é zero com o
 *      conserto e volta a crescer por linha com a `for all` de volta — numa
 *      transação que termina em `rollback`, com o caso conferindo que a regra
 *      sabotada NÃO ficou no banco para quem rodar depois.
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
    .filter((l) => l !== "" && !/^(SET|RESET|BEGIN|COMMIT|ROLLBACK|DO|INSERT 0 \d+|UPDATE \d+)$/.test(l) && !l.startsWith('{"sub"'));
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

/** [tabela, coluna do escopo, nomes das três policies por comando] — a fatia da 9614. */
const FATIA: ReadonlyArray<readonly [string, string, { update: string; insert: string; delete: string }]> = [
  ["contact_phones", "organization_id", {
    update: "tenant_isolation_contact_phones_write",
    insert: "tenant_isolation_contact_phones_insert",
    delete: "tenant_isolation_contact_phones_delete",
  }],
  ["contact_identities", "organization_id", {
    update: "tenant_isolation_contact_identities_write",
    insert: "tenant_isolation_contact_identities_insert",
    delete: "tenant_isolation_contact_identities_delete",
  }],
  ["contacts", "organization_id", {
    update: "tenant_isolation_contacts_write",
    insert: "tenant_isolation_contacts_insert",
    delete: "tenant_isolation_contacts_delete",
  }],
  ["organizations", "id", {
    update: "orgs_write_platform_admin",
    insert: "orgs_insert",
    delete: "orgs_delete",
  }],
  ["team_invites", "organization_id", {
    update: "team_invites_write",
    insert: "team_invites_insert",
    delete: "team_invites_delete",
  }],
];

/** O `USING` da LEITURA antes da 9614 — a policy de leitura não foi tocada. */
const LEITURA_ANTIGA: Record<string, string> = {
  contact_phones: "organization_id in (select public.fn_user_org_ids())",
  contact_identities: "organization_id in (select public.fn_user_org_ids())",
  contacts:
    "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
  organizations: "id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
  team_invites:
    "public.fn_is_platform_admin() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
};

/** O `USING`/`WITH CHECK` da escrita antes da 9614 — era UM, valendo para os quatro comandos. */
const ESCRITA_ANTIGA: Record<string, string> = {
  contact_phones:
    "organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'agent')",
  contact_identities:
    "organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'agent')",
  contacts:
    "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin_full()",
  organizations: "public.fn_is_platform_admin_full()",
  team_invites:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'admin'))",
};

const ORG_A = "dddddddd-5422-5000-8000-0000000000aa";
const ORG_B = "dddddddd-5422-5000-8000-0000000000bb";
const ADMIN_A = "dddddddd-5422-5000-8000-0000000000a1";
const MANAGER_A = "dddddddd-5422-5000-8000-0000000000a2";
const AGENT_A = "dddddddd-5422-5000-8000-0000000000a3";
const VIEWER_A = "dddddddd-5422-5000-8000-0000000000a4";
const ADMIN_B = "dddddddd-5422-5000-8000-0000000000b1";
const FULL = "dddddddd-5422-5000-8000-0000000000f1";
const READONLY = "dddddddd-5422-5000-8000-0000000000f2";

const PAPEIS = [ADMIN_A, MANAGER_A, AGENT_A, VIEWER_A, ADMIN_B, FULL, READONLY];
/** 300 linhas: a chamada é por linha, e 300 não se confunde com ruído de arredondamento. */
const LINHAS = 300;

beforeAll(() => {
  dados(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',   'contatos5422-admin@invariant.test'),
      ('${MANAGER_A}', 'contatos5422-manager@invariant.test'),
      ('${AGENT_A}',   'contatos5422-agent@invariant.test'),
      ('${VIEWER_A}',  'contatos5422-viewer@invariant.test'),
      ('${ADMIN_B}',   'contatos5422-admin-b@invariant.test'),
      ('${FULL}',      'contatos5422-full@invariant.test'),
      ('${READONLY}',  'contatos5422-readonly@invariant.test')
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'contatos-5422-a', 'Contatos 5422 A', 'Contatos 5422 A'),
      ('${ORG_B}', 'contatos-5422-b', 'Contatos 5422 B', 'Contatos 5422 B')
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
      ('${FULL}',     '${FULL}', 'full',             false, 'invariante 5422 contatos'),
      ('${READONLY}', '${FULL}', 'support_readonly', false, 'invariante 5422 contatos');
    delete from public.contact_phones where organization_id in ('${ORG_A}', '${ORG_B}');
    delete from public.contacts where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into public.contacts (organization_id, name, display_name)
      select '${ORG_A}', 'sonda 5422 ' || g, 'sonda 5422 ' || g from generate_series(1, ${LINHAS}) g;
    insert into public.contacts (organization_id, name, display_name)
      values ('${ORG_B}', 'sonda 5422 da outra', 'sonda 5422 da outra');
    insert into public.contact_phones (organization_id, contact_id, phone_number, tipo)
      select c.organization_id, c.id,
             public.fn_telefone_canonico('11' || lpad(split_part(c.name, 'sonda 5422 ', 2), 9, '0')),
             'celular'
        from public.contacts c
       where c.organization_id = '${ORG_A}' and c.name like 'sonda 5422 %';
    insert into public.contact_phones (organization_id, contact_id, phone_number, tipo)
      select c.organization_id, c.id, public.fn_telefone_canonico('11999990000'), 'celular'
        from public.contacts c
       where c.organization_id = '${ORG_B}' and c.name like 'sonda 5422 %';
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
 * decide e o que as DUAS policies de antes decidiam. Nas tabelas de escopo
 * simples as expressões dependem só de `organization_id` (de `id`, em
 * `organizations`): o universo é todo escopo alcançável, avaliado nas duas
 * organizações, então a igualdade vale para toda linha.
 *
 * `contacts` ganhou, na migration 9661 (#4381), uma leitura que depende também
 * de `id` e `created_by_user_id` (`fn_contact_scope`, que resolve o que é da
 * SESSÃO uma vez e só chega na linha no ramo do recorte ligado). O universo dela é um
 * conjunto SINTÉTICO que cobre as combinações que importam — criador nulo, dono
 * da própria organização, colega e usuário de fora —, avaliado nas duas
 * organizações. Com os settings de fábrica (modo `own_and_unassigned` e opção
 * desligada), a função tem de decidir exatamente como a leitura antiga por
 * organização; é essa a igualdade que este caso prova. A fatia do recorte novo
 * (modo `own` + opção ligada) tem invariante próprio
 * (`contatos-do-colega-no-modo-so-os-seus.test.ts`).
 */
const UNIVERSO_CONTATOS = `
  (values
    ('${ORG_A}'::uuid, 'dddddddd-5422-6000-8000-000000000001'::uuid, null::uuid,       'propria'),
    ('${ORG_A}'::uuid, 'dddddddd-5422-6000-8000-000000000002'::uuid, '${ADMIN_A}'::uuid, 'propria'),
    ('${ORG_A}'::uuid, 'dddddddd-5422-6000-8000-000000000003'::uuid, '${AGENT_A}'::uuid, 'propria'),
    ('${ORG_A}'::uuid, 'dddddddd-5422-6000-8000-000000000004'::uuid, '${ADMIN_B}'::uuid, 'propria'),
    ('${ORG_B}'::uuid, 'dddddddd-5422-6000-8000-000000000005'::uuid, null::uuid,       'alheia'),
    ('${ORG_B}'::uuid, 'dddddddd-5422-6000-8000-000000000006'::uuid, '${ADMIN_A}'::uuid, 'alheia')
  ) v(organization_id, id, created_by_user_id, ponto)
`;

function divergenciasDeAlcance(): string[] {
  const ruins: string[] = [];
  for (const [tabela, coluna] of FATIA) {
    const vivas = policiesVivas(tabela);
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
    const upd = decisao(tabela, "UPDATE");
    const del = decisao(tabela, "DELETE");
    // Um processo por PAPEL (não por linha): cada `do` troca o JWT da sessão e a
    // linha devolve papel + escopo, para o diff nomear quem divergiu.
    const consulta = (papel: string) => `
      do $$ begin perform set_config('request.jwt.claims', '{"sub":"${papel}"}', false); end $$;
      select '${papel}|' || ${coluna}::text || '|' || ponto
        || '|' || (${leitura})::int
        || '|' || ((${LEITURA_ANTIGA[tabela]}) or (${ESCRITA_ANTIGA[tabela]}))::int
        || '|' || (${ins})::int || '|' || (${upd})::int || '|' || (${del})::int
        || '|' || (${ESCRITA_ANTIGA[tabela]})::int
        from ${
          tabela === "contacts"
            ? UNIVERSO_CONTATOS
            : `(values ('${ORG_A}'::uuid, 'propria'), ('${ORG_B}'::uuid, 'alheia')) v(${coluna}, ponto)`
        };`;
    const linhas = dados(`set role authenticated;\n${PAPEIS.map(consulta).join("\n")}`);
    for (const linha of linhas) {
      const [papel, org, ponto, leituraViva, leituraAntiga, i2, u2, d2, escritaAntiga] = linha.split("|");
      if (leituraViva !== leituraAntiga) {
        ruins.push(`${tabela} ${papel} ${org} ${ponto}: SELECT vê ${leituraViva}, antes via ${leituraAntiga}`);
      }
      for (const [cmd, valor] of [["INSERT", i2], ["UPDATE", u2], ["DELETE", d2]] as const) {
        if (valor !== escritaAntiga) ruins.push(`${tabela} ${papel} ${org} ${ponto} ${cmd}: ${valor} != ${escritaAntiga}`);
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

describe("9614 — a leitura dos contatos e da organização não paga a regra de escrita", () => {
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
        `explain (costs off, verbose) select count(*) from public.${tabela} where ${tabela === "organizations" ? "id" : "organization_id"} = '${ORG_A}';`,
      ).join("\n");
      // `contacts` delega a leitura a `fn_contact_scope()` desde a 9661
      // (#4381, reformulada para o escopo por consulta); o marcador de "a RLS
      // rodou" muda, o que se cobra não: nada do caminho de escrita
      // (`_full`/`role_at_least`) pode aparecer.
      const marcador = tabela === "contacts" ? "fn_contact_scope" : "fn_user_org_ids";
      expect(plano, `${tabela}: plano sem RLS (controle positivo)`).toContain(marcador);
      expect(plano, `${tabela}: a leitura ainda paga o _full da escrita`).not.toContain("fn_is_platform_admin_full");
      if (tabela !== "team_invites") {
        expect(plano, `${tabela}: a leitura ainda paga o papel da escrita`).not.toContain("fn_role_at_least");
      } else {
        // `team_invites` paga `manager` na PRÓPRIA leitura; o que se prova aqui é que
        // o único pagamento é o da leitura, e não o `admin` da escrita dobrado por OR.
        expect(plano, "team_invites: a leitura perdeu a régua de manager").toContain("fn_role_at_least");
      }
    }
  });

  it("alcance igual: para todo papel e toda organização, SELECT e escrita decidem como antes", () => {
    expect(divergenciasDeAlcance()).toEqual([]);
  }, 120_000);

  it("a CONTAGEM de chamadas ao helper da escrita é zero na leitura (300 linhas, sem cronômetro)", () => {
    // De DENTRO da organização o `OR` da leitura curto-circuita; quem paga o termo
    // de escrita é quem lê de FORA — a policy de leitura já disse não e o `for all`
    // ainda obriga a avaliar a regra de escrita, linha a linha, para 0 resultados.
    expect(
      chamadasAposRodar(ADMIN_B, `select count(*) from public.contacts where organization_id = '${ORG_A}';`, "fn_is_platform_admin_full"),
    ).toBe(0);
    expect(
      chamadasAposRodar(MANAGER_A, `select count(*) from public.contact_phones where organization_id = '${ORG_A}';`),
    ).toBe(0);
  });

  it("SABOTAGEM: devolvida a for all, o contador acusa uma chamada por linha", () => {
    // A `for all` de volta, numa transação, medida pelo MESMO instrumento do caso
    // anterior — um zero por instrumento quebrado não passaria aqui. A sonda é
    // `contacts` lida de FORA da organização: a leitura é `A or pure`, a escrita
    // `A or _full`, então não há absorção possível e `_full` roda por linha.
    //
    // ⚠️ A transação termina em ROLLBACK, e o fim do caso confere o banco. Com
    // `commit` — o que este caso fazia — a regra sabotada ficava no banco de
    // teste e contaminava todo caso e todo arquivo que rodasse depois; a suíte
    // é embaralhada por ARQUIVO, então o estrago não tinha ordem previsível. O
    // contador não se perde: `pg_stat_get_xact_function_calls` é lido DENTRO da
    // transação, antes do desfecho.
    const ddl = `
      begin;
      drop policy if exists tenant_isolation_contacts_write on public.contacts;
      create policy tenant_isolation_contacts_write on public.contacts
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
      select 'L:' || count(*) from public.contacts where organization_id = '${ORG_A}';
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
        Number(noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = 'fn_is_platform_admin_full';`)),
      );
      if (coletor > 0) break;
    }
    expect(
      Math.max(naTransacao, coletor),
      `chamadas por linha com a for all de volta (xact=${naTransacao}, coletor=${coletor})`,
    ).toBeGreaterThanOrEqual(LINHAS);

    // E o banco DEPOIS do caso: a `for all` da sabotagem não sobreviveu.
    // Medir não pode deixar rastro — com `commit` esta conferência acusava a
    // regra sabotada ainda no lugar, e era ela que contaminava quem rodasse
    // depois. Aqui ela é a prova de que o `rollback` desfez tudo: a policy
    // voltou a ser de UPDATE, e `contacts` não tem nenhuma policy para ALL.
    expect(
      noBanco(
        `select count(*) from pg_policies where schemaname = 'public' and tablename = 'contacts'
           and policyname = 'tenant_isolation_contacts_write' and cmd = 'UPDATE';`,
      ),
      "a regra de escrita original não voltou depois do rollback",
    ).toBe("1");
    expect(
      noBanco(
        `select count(*) from pg_policies where schemaname = 'public' and tablename = 'contacts'
           and cmd = 'ALL';`,
      ),
      "a for all da sabotagem sobreviveu ao fim do caso",
    ).toBe("0");
  });
});
