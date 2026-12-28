import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * AS DEZ ÚLTIMAS TABELAS DA #5422 NÃO PAGAM A REGRA DE ESCRITA NA LEITURA
 * (migration 9667, fatia 10).
 *
 * `for all` também vale para SELECT: a policy de escrita entrava, somada por OR
 * à policy de leitura, no qual de TODA leitura destas dez tabelas. É o defeito
 * que a 0553 consertou em `catalog_products_write` e que a série da #5422 vem
 * consertando desde a 9602 — esta fatia fecha as que sobravam.
 *
 * O que o conserto não pode mudar fica preso aqui:
 *   1. nenhuma das dez tem policy para ALL, e cada comando tem UMA permissiva
 *      própria (SELECT, INSERT, UPDATE, DELETE) — o `_write` fica no UPDATE —, e
 *      as restritivas são só as travas `support_write_{insert,update,delete}`;
 *   2. o USING/WITH CHECK das policies vivas é EXATAMENTE o texto de antes,
 *      comparado pelo próprio parser: a policy de controle nasce com a
 *      expressão original numa tabela de mesma forma e o `pg_get_expr` das duas
 *      tem de bater, comando a comando (INSERT pelo WITH CHECK, UPDATE por
 *      USING e WITH CHECK, DELETE pelo USING);
 *   3. a escrita continua recusada para quem já era recusado: `manager` fora do
 *      `admin` em `voip_trunk_settings`, `agent` fora do `manager` em
 *      `message_template_groups`.
 *
 * ─── Por que a prova é de CATÁLOGO, e não um `explain` ───────────────────────
 *
 * A sonda natural seria o plano da leitura (`explain` sem citar o helper da
 * escrita), como no invariante da 0553. Medido nesta base antes do conserto:
 * as dez estão VAZIAS, e o planner resolve `select count(*) …` sobre relação
 * vazia como `Result` — sem Seq Scan, sem qual, sem nada para ler. O
 * instrumento devolve "plano limpo" mesmo com a `for all` viva: zero por cegueira
 * do medidor, não por conserto. Semear as dez exigiria satisfazer as FKs de
 * todas (versão de agente, produto do catálogo, negócio, credencial cifrada), e
 * a prova que importa — a expressão é a MESMA — o catálogo dá inteira.
 *
 * Conectar como `postgres` mediria NADA (rolbypassrls = t): os casos de escrita
 * rodam como `authenticated` com o JWT do usuário.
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

/** A última linha de DADOS da sessão: `SET` e o eco do `set_config` não contam. */
function comoUsuario(userId: string, script: string): string {
  const linhas = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${script}
  `)
    .split("\n")
    .filter((l) => l !== "" && l !== "SET" && !l.startsWith('{"sub"'));
  return linhas.at(-1) ?? "";
}

function noBanco(script: string): string {
  return sql(`reset role;\n${script}`).split("\n").pop() ?? "";
}

interface Fatia {
  readonly tabela: string;
  /** `USING` da policy de leitura, como estava no `baseline.sql` antes da 9667. */
  readonly leitura: string;
  /** `USING`/`WITH CHECK` da policy de escrita `for all`, idem. */
  readonly escrita: string;
  /** `null` quando a escrita não declara `to` (o `for all` original também não). */
  readonly papeis: string | null;
  /** `false` em `lead_field_proposals`: o predicado cita a própria tabela pelo nome. */
  readonly comparavel: boolean;
}

/**
 * O texto de ANTES vem do `baseline.sql` de `origin/main`: é a expressão que a
 * `for all` usava, copiada aqui para a policy de controle. `message_templates`
 * mantém a forma sem `public.` (é assim que a 0060 a escreveu).
 */
const FATIA: readonly Fatia[] = [
  {
    tabela: "ai_agent_version_channels",
    leitura: "organization_id in (select * from public.fn_user_org_ids())",
    escrita:
      "organization_id in (select * from public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'admin')",
    papeis: null,
    comparavel: true,
  },
  {
    tabela: "automation_rules",
    leitura:
      "(organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin()",
    escrita:
      "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
    papeis: null,
    comparavel: true,
  },
  {
    tabela: "catalog_product_presentations",
    leitura:
      "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
    escrita:
      "public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'manager'))",
    papeis: null,
    comparavel: true,
  },
  {
    tabela: "external_db_connections",
    leitura: "organization_id in (select * from public.fn_user_org_ids())",
    escrita:
      "organization_id in (select * from public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'admin')",
    papeis: null,
    comparavel: true,
  },
  {
    tabela: "lead_field_proposals",
    leitura: "",
    escrita: "",
    papeis: "authenticated",
    comparavel: false,
  },
  {
    tabela: "message_template_groups",
    leitura:
      "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()",
    escrita:
      "organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'manager')",
    papeis: "authenticated",
    comparavel: true,
  },
  {
    // Fora da comparação textual: a 9517 reescreve `message_templates_select` e
    // `message_templates_write` com `(select auth.uid())`/`(select …)` DEPOIS do
    // bloco desta migration, então o texto vivo é o da 9517, não o da 0060. A
    // semântica é provada por comportamento, no bloco do fim do arquivo.
    tabela: "message_templates",
    comparavel: false,
    leitura:
      "(organization_id in (select fn_user_org_ids()) and (owner_user_id is null or owner_user_id = auth.uid())) or fn_is_platform_admin()",
    escrita:
      "organization_id in (select fn_user_org_ids()) and ((owner_user_id = auth.uid() and fn_role_at_least(organization_id, 'agent')) or (owner_user_id is null and fn_role_at_least(organization_id, 'manager')))",
    papeis: null,
  },
  {
    tabela: "proposal_templates",
    leitura:
      "(organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin()",
    escrita:
      "organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'manager')",
    papeis: null,
    comparavel: true,
  },
  {
    tabela: "voice_calls",
    leitura: "organization_id in (select public.fn_user_org_ids())",
    escrita:
      "organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'agent')",
    papeis: null,
    comparavel: true,
  },
  {
    tabela: "voip_trunk_settings",
    leitura: "organization_id in (select public.fn_user_org_ids())",
    escrita:
      "organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'admin')",
    papeis: null,
    comparavel: true,
  },
];

const ORG_A = "eeeeeeee-9667-4000-8000-0000000000aa";
const ORG_B = "eeeeeeee-9667-4000-8000-0000000000bb";
const ADMIN_A = "eeeeeeee-9667-4000-8000-0000000000a1";
const MANAGER_A = "eeeeeeee-9667-4000-8000-0000000000a2";
const AGENT_A = "eeeeeeee-9667-4000-8000-0000000000a3";
const ADMIN_B = "eeeeeeee-9667-4000-8000-0000000000b1";

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',   'admin-9667@invariant.test'),
      ('${MANAGER_A}', 'manager-9667@invariant.test'),
      ('${AGENT_A}',   'agent-9667@invariant.test'),
      ('${ADMIN_B}',   'admin-b-9667@invariant.test')
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'onda-9667-a', 'Onda 9667 A', 'Onda 9667 A'),
      ('${ORG_B}', 'onda-9667-b', 'Onda 9667 B', 'Onda 9667 B')
    on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ADMIN_A}',   '${ORG_A}', 'admin',   now()),
      ('${MANAGER_A}', '${ORG_A}', 'manager', now()),
      ('${AGENT_A}',   '${ORG_A}', 'agent',   now()),
      ('${ADMIN_B}',   '${ORG_B}', 'admin',   now())
    on conflict do nothing;
    delete from public.message_template_groups where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into public.message_template_groups (organization_id, name)
      values ('${ORG_A}', 'sonda 9667');

    -- A tabela de CONTROLE: mesmas colunas que as dez policies citam, para o
    -- parser deparar a expressão original exatamente como a deparava na tabela
    -- de verdade (coluna sem qualificação, função com o mesmo search_path).
    -- Sem RLS ligada: policy aqui é inerte, só serve para o pg_get_expr.
    drop table if exists public.zz_controle_9667;
    create table public.zz_controle_9667 (organization_id uuid, owner_user_id uuid);
  `);
});

/** `qual` e `with_check` deparados por `pg_get_expr` para a policy pedida. */
function expressao(relacao: string, policy: string): { usando: string; check: string } {
  const linha = noBanco(`
    select coalesce(pg_get_expr(polqual, polrelid), '') || E'\\t'
        || coalesce(pg_get_expr(polwithcheck, polrelid), '')
      from pg_policy
     where polrelid = '${relacao}'::regclass and polname = '${policy}';
  `);
  const [usando = "", check = ""] = linha.split("\t");
  return { usando, check };
}

/** Cria a policy de controle com o TEXTO de antes e devolve a expressão deparada. */
function controle(policy: string, comando: string, expressaoSql: string, papeis: string | null) {
  const to = papeis ? ` to ${papeis}` : "";
  const corpo =
    comando === "insert"
      ? `with check (${expressaoSql})`
      : comando === "select" || comando === "delete"
        ? `using (${expressaoSql})`
        : `using (${expressaoSql}) with check (${expressaoSql})`;
  noBanco(`
    drop policy if exists ${policy} on public.zz_controle_9667;
    create policy ${policy} on public.zz_controle_9667 for ${comando}${to} ${corpo};
  `);
  return expressao("public.zz_controle_9667", policy);
}

describe("as dez tabelas da #5422 — um comando por policy, sem ALL", () => {
  it.each(FATIA.map((f) => f.tabela))(
    "%s: SELECT/INSERT/UPDATE/DELETE, cada um com uma permissiva",
    (tabela) => {
      const distribuicao = noBanco(`
        select coalesce(string_agg(cmd || ':' || n, ',' order by cmd), '')
          from (
            select cmd, count(*)::int n
              from pg_policies
             where schemaname = 'public' and tablename = '${tabela}'
               and permissive = 'PERMISSIVE'
             group by cmd
          ) s;
      `);
      // O RED desta fatia: enquanto a escrita for `for all`, a linha é
      // "ALL:1,SELECT:1" e o caso reprova nomeando a tabela.
      expect(distribuicao).toBe("DELETE:1,INSERT:1,SELECT:1,UPDATE:1");
    },
  );

  // O filtro de cima olha só as permissivas, e uma RESTRITIVA de SELECT ou ALL
  // entra com AND em toda leitura: com a regra de escrita dentro, muda o que se lê
  // sem passar por ele. As únicas restritivas aceitas são as três travas de
  // suporte, que não valem para SELECT.
  it.each(FATIA.map((f) => f.tabela))(
    "%s: as restritivas são só support_write_{delete,insert,update}",
    (tabela) => {
      const restritivas = noBanco(`
        select coalesce(string_agg(cmd || ':' || policyname, ',' order by cmd, policyname), '')
          from pg_policies
         where schemaname = 'public' and tablename = '${tabela}'
           and permissive = 'RESTRICTIVE';
      `);
      expect(restritivas).toBe(
        "DELETE:support_write_delete,INSERT:support_write_insert,UPDATE:support_write_update",
      );
    },
  );
});

describe("o alcance é o de antes — expressão por expressão", () => {
  it.each(FATIA.filter((f) => f.comparavel))(
    "$tabela: leitura e escrita com o MESMO texto de antes",
    ({ tabela, leitura, escrita, papeis }) => {
      // Só a PERMISSIVA, como no bloco de cima. A restritiva `support_write_update`
      // também é UPDATE, e `noBanco` fica com a última linha: quando um bloco do
      // baseline reaplica as travas de suporte depois da 9667, ela passa a vir por
      // último e a sonda lê a policy errada (#6729: 8 casos vermelhos). Filtrar pelo
      // tipo e não pelo nome não deixa passar uma permissiva que se chame
      // `support_write_*`; e a restritiva não entra no OR da leitura, que é o que
      // este arquivo protege.
      const nomeBase = noBanco(`
        select policyname
          from pg_policies
         where schemaname = 'public' and tablename = '${tabela}' and cmd = 'UPDATE'
           and permissive = 'PERMISSIVE';
      `);
      const semWrite = nomeBase.replace(/_write$/, "");
      const nomeLeitura = noBanco(`
        select policyname
          from pg_policies
         where schemaname = 'public' and tablename = '${tabela}' and cmd = 'SELECT'
           and permissive = 'PERMISSIVE';
      `);

      // SELECT: a policy de leitura não foi tocada.
      const leituraViva = expressao(`public.${tabela}`, nomeLeitura);
      const leituraAntiga = controle("ctrl_select", "select", leitura, papeis);
      expect(leituraViva.usando).toBe(leituraAntiga.usando);

      // UPDATE: USING **e** WITH CHECK.
      const updateViva = expressao(`public.${tabela}`, nomeBase);
      const updateAntigo = controle("ctrl_update", "update", escrita, papeis);
      expect(updateViva.usando).toBe(updateAntigo.usando);
      expect(updateViva.check).toBe(updateAntigo.check);

      // INSERT decide pelo WITH CHECK; DELETE pelo USING.
      const insertViva = expressao(`public.${tabela}`, `${semWrite}_insert`);
      const insertAntigo = controle("ctrl_insert", "insert", escrita, papeis);
      expect(insertViva.check).toBe(insertAntigo.check);

      const deleteViva = expressao(`public.${tabela}`, `${semWrite}_delete`);
      const deleteAntigo = controle("ctrl_delete", "delete", escrita, papeis);
      expect(deleteViva.usando).toBe(deleteAntigo.usando);
    },
  );
});

describe("voip_trunk_settings — a escrita continua sendo do admin", () => {
  it("o manager da própria organização NÃO cadastra o trunk (42501)", () => {
    expect(() =>
      comoUsuario(
        MANAGER_A,
        `insert into public.voip_trunk_settings
           (organization_id, host, username, password_encrypted, password_iv,
            password_tag, password_last4, endpoint_name)
         values ('${ORG_A}', 'sip.invalid', 'sonda-manager', decode('00', 'hex'), decode('00', 'hex'),
                 decode('00', 'hex'), '0000', 'sonda-manager');`,
      ),
    ).toThrow(/row-level security/);
  });

  it("o admin cadastra e apaga o trunk da própria organização; o manager não apaga", () => {
    comoUsuario(
      ADMIN_A,
      `insert into public.voip_trunk_settings
         (organization_id, host, username, password_encrypted, password_iv,
          password_tag, password_last4, endpoint_name)
       values ('${ORG_A}', 'sip.invalid', 'sonda-admin', decode('00', 'hex'), decode('00', 'hex'),
               decode('00', 'hex'), '0000', 'sonda-admin');`,
    );
    const quantos = () =>
      noBanco(`select count(*) from public.voip_trunk_settings where organization_id = '${ORG_A}';`);
    expect(quantos()).toBe("1");

    comoUsuario(
      MANAGER_A,
      `delete from public.voip_trunk_settings where organization_id = '${ORG_A}';`,
    );
    expect(quantos()).toBe("1");

    comoUsuario(
      ADMIN_A,
      `delete from public.voip_trunk_settings where organization_id = '${ORG_A}';`,
    );
    expect(quantos()).toBe("0");
  });
});

describe("message_template_groups — a escrita continua sendo do manager", () => {
  it("o agent da própria organização NÃO cria grupo (42501)", () => {
    expect(() =>
      comoUsuario(
        AGENT_A,
        `insert into public.message_template_groups (organization_id, name)
           values ('${ORG_A}', 'grupo do agent');`,
      ),
    ).toThrow(/row-level security/);
  });

  it("o manager cria, e o agent não apaga o grupo da organização", () => {
    comoUsuario(
      MANAGER_A,
      `insert into public.message_template_groups (organization_id, name)
         values ('${ORG_A}', 'grupo do manager');`,
    );
    const quantos = () =>
      noBanco(`select count(*) from public.message_template_groups where organization_id = '${ORG_A}';`);
    expect(quantos()).toBe("2");

    comoUsuario(
      AGENT_A,
      `delete from public.message_template_groups where organization_id = '${ORG_A}';`,
    );
    expect(quantos()).toBe("2");
  });
});

describe("message_templates — a escrita continua a do dono e a do manager", () => {
  it("o agent cria a resposta PESSOAL dele", () => {
    comoUsuario(
      AGENT_A,
      `insert into public.message_templates
         (organization_id, owner_user_id, title, body, created_by_user_id)
       values ('${ORG_A}', '${AGENT_A}', 'pessoal 9667', 'corpo', '${AGENT_A}');`,
    );
    const quantas = noBanco(
      `select count(*) from public.message_templates
        where organization_id = '${ORG_A}' and owner_user_id = '${AGENT_A}';`,
    );
    expect(quantas).toBe("1");
  });

  it("o agent NÃO cria a COMPARTILHADA (owner nulo é do manager) — 42501", () => {
    expect(() =>
      comoUsuario(
        AGENT_A,
        `insert into public.message_templates (organization_id, title, body)
           values ('${ORG_A}', 'compartilhada do agent', 'corpo');`,
      ),
    ).toThrow(/row-level security/);
  });

  it("o manager cria a compartilhada, e o agent não a apaga", () => {
    comoUsuario(
      MANAGER_A,
      `insert into public.message_templates (organization_id, title, body)
         values ('${ORG_A}', 'compartilhada do manager', 'corpo');`,
    );
    const compartilhadas = () =>
      noBanco(
        `select count(*) from public.message_templates
          where organization_id = '${ORG_A}' and owner_user_id is null;`,
      );
    expect(compartilhadas()).toBe("1");

    comoUsuario(
      AGENT_A,
      `delete from public.message_templates
        where organization_id = '${ORG_A}' and owner_user_id is null;`,
    );
    expect(compartilhadas()).toBe("1");
  });
});

describe("a leitura continua alcançando o que alcançava", () => {
  it("o agent da organização lê os grupos dela e nada da vizinha", () => {
    const total = noBanco(
      `select count(*) from public.message_template_groups where organization_id = '${ORG_A}';`,
    );
    const daPropria = comoUsuario(
      AGENT_A,
      `select count(*) from public.message_template_groups where organization_id = '${ORG_A}';`,
    );
    const daVizinha = comoUsuario(
      AGENT_A,
      `select count(*) from public.message_template_groups where organization_id = '${ORG_B}';`,
    );
    expect(daPropria).toBe(total);
    expect(daVizinha).toBe("0");
  });
});