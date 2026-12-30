/**
 * CONTA DE RECEBIMENTO — ENTREGA 1 (#4093/#4241; desenho do PR #6482, §8.2 e §13.1).
 *
 * Esta é a primeira fatia da Entrega 1 de pagamentos na conversa: o contrato de
 * BANCO da conta de recebimento, sem serviço, sem API e sem tela. O que se prova
 * aqui, contra o Postgres real do `scripts/test-db.sh` (baseline aplicado em
 * install + update):
 *
 *   1. a migration 9779 e o baseline criam a tabela e a view segura, e os dois
 *      blocos são reaplicáveis;
 *   2. no máximo UMA conta ATIVA por empresa: o índice único parcial recusa a
 *      segunda e, desativando a primeira, a segunda entra (a anterior não é
 *      apagada);
 *   3. `authenticated` NÃO lê as colunas cifradas nem insere/altera/apaga a
 *      tabela; lê a projeção segura da própria empresa e não vê a outra; `anon`
 *      não alcança nada; `service_role` recebe tudo;
 *   4. `provider` é conferido só pela FORMA; `mode` é `teste`/`producao`; as
 *      quatro colunas do segredo do aviso andam juntas ou são todas nulas.
 *
 * Sabotagem medida em `/tmp/4093-sabot.log`: tirar o índice único parcial ou
 * devolver SELECT de uma coluna cifrada deixa este arquivo vermelho.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql } from "./gov-helpers";

const RAIZ = join(__dirname, "..", "..");
const MIGRATION = "supabase/migrations/20261220140000_9779_conta_de_recebimento_entrega1.sql";
const BASELINE = join(RAIZ, "supabase", "baseline.sql");
const MARCA_NO_BASELINE = "-- ---- conta de recebimento do pagamento na conversa";

const ORG_A = "dddddddd-0000-4000-8000-000000000001";
const ORG_B = "dddddddd-0000-4000-8000-000000000002";
const ORG_C = "dddddddd-0000-4000-8000-000000000003";
const USER_A = "dddddddd-1111-4000-8000-000000000001";
const USER_B = "dddddddd-1111-4000-8000-000000000002";
const CONTA_A = "dddddddd-aaaa-4000-8000-000000000001";
const CONTA_B = "dddddddd-bbbb-4000-8000-000000000002";
const CONTA_C = "dddddddd-cccc-4000-8000-000000000001";
const CONTA_C2 = "dddddddd-cccc-4000-8000-000000000002";
const CONTA_FORMA = "dddddddd-ffff-4000-8000-000000000001";
const CONTA_LOCATOR_DUP = "dddddddd-dddd-4000-8000-000000000001";
const CONTA_BY_FK = "dddddddd-eeee-4000-8000-000000000001";

const TABELA = "public.organization_payment_gateways";
const VIEW = "public.organization_payment_gateways_safe";
const CIFRADAS = [
  "api_key_encrypted",
  "api_key_iv",
  "api_key_tag",
  "webhook_secret_encrypted",
  "webhook_secret_iv",
  "webhook_secret_tag",
] as const;
const COLUNAS_DA_VIEW = [
  "id",
  "organization_id",
  "webhook_locator",
  "provider",
  "mode",
  "api_key_last4",
  "webhook_id",
  "webhook_secret_last4",
  "account_id",
  "account_name",
  "prontidao",
  "prontidao_em",
  "is_active",
  "created_by",
  "updated_by",
  "created_at",
  "updated_at",
] as const;

function seedBase(): void {
  sql(`
    insert into auth.users (id, email) values
      ('${USER_A}', 'conta-recebimento-a@invariant.test'),
      ('${USER_B}', 'conta-recebimento-b@invariant.test')
      on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'conta-recebimento-a', 'Conta Recebimento A', 'Conta A'),
      ('${ORG_B}', 'conta-recebimento-b', 'Conta Recebimento B', 'Conta B'),
      ('${ORG_C}', 'conta-recebimento-c', 'Conta Recebimento C', 'Conta C')
      on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${USER_A}', '${ORG_A}', 'agent', now()),
      ('${USER_B}', '${ORG_B}', 'agent', now())
      on conflict do nothing;

    insert into public.organization_payment_gateways
      (id, organization_id, webhook_locator, provider, mode,
       api_key_encrypted, api_key_iv, api_key_tag, api_key_last4,
       webhook_id, webhook_secret_encrypted, webhook_secret_iv, webhook_secret_tag, webhook_secret_last4,
       account_id, account_name, is_active)
    values
      ('${CONTA_A}', '${ORG_A}', 'loc-conta-invariante-a', 'asaas', 'teste',
       decode('01', 'hex'), decode('02', 'hex'), decode('03', 'hex'), '4242',
       'wh-conta-a', decode('0a', 'hex'), decode('0b', 'hex'), decode('0c', 'hex'), '9876',
       'acc-conta-a', 'Conta Invariante A', true),
      ('${CONTA_B}', '${ORG_B}', 'loc-conta-invariante-b', 'asaas', 'producao',
       decode('11', 'hex'), decode('12', 'hex'), decode('13', 'hex'), '1357',
       null, null, null, null, null,
       'acc-conta-b', 'Conta Invariante B', true),
      ('${CONTA_C}', '${ORG_C}', 'loc-conta-invariante-c', 'asaas', 'teste',
       decode('21', 'hex'), decode('22', 'hex'), decode('23', 'hex'), '2468',
       null, null, null, null, null,
       null, null, true)
      on conflict (id) do nothing;
  `);
}

beforeAll(() => {
  seedBase();
});

/** Valor de uma conta nova, com as colunas obrigatórias, para os testes de escrita. */
function contaNova(id: string, org: string, ativa: boolean): string {
  return `('${id}', '${org}', 'asaas', 'teste', decode('31', 'hex'), decode('32', 'hex'), decode('33', 'hex'), '1111', ${ativa})`;
}

/** Executa um comando como o papel dado (com JWT do usuário quando authenticated). */
function podeComo(papel: "anon" | "authenticated", userId: string | null, comando: string): boolean {
  try {
    const claims =
      papel === "authenticated" && userId !== null
        ? `select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);`
        : "";
    sql(`
      set role ${papel};
      ${claims}
      ${comando}
    `);
    return true;
  } catch {
    return false;
  }
}

function blocoDoBaseline(): string {
  const baseline = readFileSync(BASELINE, "utf8");
  const inicio = baseline.indexOf(MARCA_NO_BASELINE);
  if (inicio === -1) throw new Error(`o baseline não tem o bloco da 9779 ("${MARCA_NO_BASELINE}").`);
  const fim = baseline.indexOf("\n-- ---- ", inicio + MARCA_NO_BASELINE.length);
  return baseline.slice(inicio, fim === -1 ? undefined : fim);
}

describe("9779 — a migration e o baseline criam a tabela e a view segura", () => {
  it("a tabela e a view existem depois do baseline", () => {
    expect(sql(`select to_regclass('${TABELA}') is not null;`)).toBe("t");
    expect(sql(`select to_regclass('${VIEW}') is not null;`)).toBe("t");
  });

  it("a migration declara a tabela e a view e é espelhada no baseline", () => {
    const migration = readFileSync(join(RAIZ, MIGRATION), "utf8");
    expect(migration).toContain("create table if not exists public.organization_payment_gateways");
    expect(migration).toContain("create view public.organization_payment_gateways_safe");
    expect(migration).toContain("webhook_locator");
    expect(migration).toContain("unique (organization_id, id)");
    expect(migration).toContain("-- manifest: ");
    const baseline = readFileSync(BASELINE, "utf8");
    expect(baseline).toContain(MARCA_NO_BASELINE);
    expect(baseline).toContain("create table if not exists public.organization_payment_gateways");
    expect(baseline).toContain("create view public.organization_payment_gateways_safe");
    expect(baseline).toContain("create unique index if not exists organization_payment_gateways_webhook_locator_idx");
  });

  it("a migration cria tabela e view do ZERO (transação que é revertida depois)", () => {
    const migration = readFileSync(join(RAIZ, MIGRATION), "utf8");
    expect(() =>
      sql(`
        begin;
        drop view if exists ${VIEW};
        -- cascade: desde a 9837 a cobrança aponta para a conta.
        drop table if exists ${TABELA} cascade;
        ${migration}
        do $conta_recebimento_prova$
        begin
          if to_regclass('${TABELA}') is null then
            raise exception 'migration 9779 não criou a tabela';
          end if;
          if to_regclass('${VIEW}') is null then
            raise exception 'migration 9779 não criou a view';
          end if;
        end
        $conta_recebimento_prova$;
        rollback;
      `),
    ).not.toThrow();
    // A transação foi revertida: a tabela e as sementes continuam de pé.
    expect(sql(`select count(*) from ${TABELA} where organization_id in ('${ORG_A}', '${ORG_B}');`)).toBe("2");
  });

  it("reaplicar duas vezes o bloco do baseline é idempotente", () => {
    const bloco = blocoDoBaseline();
    expect(bloco).toContain("create unique index if not exists organization_payment_gateways_uma_ativa_por_empresa");
    expect(bloco).toContain("create unique index if not exists organization_payment_gateways_webhook_locator_idx");
    expect(() => {
      sql(bloco);
      sql(bloco);
    }).not.toThrow();
    expect(sql(`select to_regclass('${TABELA}') is not null;`)).toBe("t");
    expect(sql(`select to_regclass('${VIEW}') is not null;`)).toBe("t");
  });

  it("o localizador da conta é único no banco inteiro: duplicado é recusado", () => {
    const locator = sql(`select webhook_locator from ${TABELA} where id = '${CONTA_A}';`);
    expect(locator).toBe("loc-conta-invariante-a");
    let estourou = false;
    let mensagem = "";
    try {
      sql(`
        insert into ${TABELA}
          (id, organization_id, webhook_locator, provider, mode,
           api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active)
        values ('${CONTA_LOCATOR_DUP}', '${ORG_B}', '${locator}', 'asaas', 'teste',
                decode('41', 'hex'), decode('42', 'hex'), decode('43', 'hex'), '9999', false);
      `);
    } catch (erro) {
      estourou = true;
      const stderr = (erro as { stderr?: string }).stderr ?? "";
      mensagem = stderr.length > 0 ? stderr : String(erro);
    }
    expect(estourou, "locator repetido em outra empresa deveria colidir").toBe(true);
    expect(mensagem).toContain("organization_payment_gateways_webhook_locator_idx");
    expect(sql(`select count(*) from ${TABELA} where webhook_locator = '${locator}';`)).toBe("1");
  });

  it("a tabela tem unique (organization_id, id) para a FK composta de gateway_id", () => {
    const definicoes = sql(`
      select pg_get_constraintdef(c.oid)
        from pg_constraint c
       where c.conrelid = '${TABELA}'::regclass
         and c.contype = 'u'
       order by 1;
    `);
    expect(definicoes).toContain("UNIQUE (organization_id, id)");
    expect(() =>
      sql(`
        begin;
        create table public.prova_fk_composta (
          organization_id uuid,
          gateway_id uuid,
          foreign key (organization_id, gateway_id)
            references ${TABELA} (organization_id, id)
        );
        rollback;
      `),
    ).not.toThrow();
  });

  it("created_by tem FK em auth.users igual a updated_by (on delete set null)", () => {
    const fks = sql(`
      select a.attname || '=' || pg_get_constraintdef(c.oid)
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
       where c.conrelid = '${TABELA}'::regclass
         and c.contype = 'f'
         and a.attname in ('created_by', 'updated_by')
       order by a.attname;
    `);
    const linhas = fks.split("\n");
    expect(linhas).toContain(
      "created_by=FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL",
    );
    expect(linhas).toContain(
      "updated_by=FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL",
    );
    expect(() =>
      sql(`
        insert into ${TABELA}
          (id, organization_id, webhook_locator, provider, mode,
           api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active, created_by)
        values ('${CONTA_BY_FK}', '${ORG_C}', 'loc-conta-fk-invalida', 'asaas', 'teste',
                decode('51', 'hex'), decode('52', 'hex'), decode('53', 'hex'), '8888', false,
                '00000000-0000-4000-8000-000000000000');
      `),
    ).toThrow();
  });
});

describe("9779 — no máximo UMA conta ativa por empresa", () => {
  it("a segunda conta ativa na mesma empresa viola o índice único parcial", () => {
    expect(
      sql(`select count(*) from ${TABELA} where organization_id = '${ORG_C}' and is_active;`),
    ).toBe("1");

    let estourou = false;
    let mensagem = "";
    try {
      sql(`
        insert into ${TABELA}
          (id, organization_id, provider, mode,
           api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active)
        values ${contaNova(CONTA_C2, ORG_C, true)};
      `);
    } catch (erro) {
      estourou = true;
      const stderr = (erro as { stderr?: string }).stderr ?? "";
      mensagem = stderr.length > 0 ? stderr : String(erro);
    }
    expect(estourou, "duas ativas na mesma empresa deveriam colidir").toBe(true);
    expect(mensagem).toContain("organization_payment_gateways_uma_ativa_por_empresa");
    expect(
      sql(`select count(*) from ${TABELA} where organization_id = '${ORG_C}' and is_active;`),
    ).toBe("1");
  });

  it("desativando a primeira, a segunda entra (a anterior não é apagada)", () => {
    sql(`update ${TABELA} set is_active = false where id = '${CONTA_C}';`);
    const entrou = sql(`
      with w as (
        insert into ${TABELA}
          (id, organization_id, provider, mode,
           api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active)
        values ${contaNova(CONTA_C2, ORG_C, true)}
        returning 1
      )
      select count(*) from w;
    `);
    expect(entrou.split("\n").pop()).toBe("1");

    expect(
      sql(`select count(*) from ${TABELA} where organization_id = '${ORG_C}' and is_active;`),
    ).toBe("1");
    expect(
      sql(`select count(*) from ${TABELA} where organization_id = '${ORG_C}' and not is_active;`),
    ).toBe("1");

    // limpeza: devolve a empresa C ao estado semeado (uma ativa, a original)
    sql(`
      delete from ${TABELA} where id = '${CONTA_C2}';
      update ${TABELA} set is_active = true where id = '${CONTA_C}';
    `);
  });

  it("contas ativas de empresas diferentes convivem (controle positivo)", () => {
    expect(
      sql(`select count(*) from ${TABELA} where is_active and organization_id in ('${ORG_A}', '${ORG_B}');`),
    ).toBe("2");
  });
});

describe("9779 — o segredo do aviso, o modo e a forma do provedor", () => {
  it("as quatro colunas do segredo do aviso andam juntas: uma sozinha é recusada", () => {
    expect(() =>
      sql(`
        insert into ${TABELA}
          (id, organization_id, provider, mode,
           api_key_encrypted, api_key_iv, api_key_tag, api_key_last4,
           webhook_secret_encrypted, is_active)
        values ('${CONTA_FORMA}', '${ORG_C}', 'asaas', 'teste',
                decode('41', 'hex'), decode('42', 'hex'), decode('43', 'hex'), '9999',
                decode('4a', 'hex'), false);
      `),
    ).toThrow();
  });

  it("mode fora de teste/producao é recusado", () => {
    expect(() =>
      sql(`
        insert into ${TABELA}
          (id, organization_id, provider, mode,
           api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active)
        values ('${CONTA_FORMA}', '${ORG_C}', 'asaas', 'homologacao',
                decode('41', 'hex'), decode('42', 'hex'), decode('43', 'hex'), '9999', false);
      `),
    ).toThrow();
  });

  it("provider confere só a FORMA: caixa alta ou curto demais é recusado", () => {
    for (const provider of ["Asaas", "ab", "a".repeat(33)]) {
      expect(() =>
        sql(`
          insert into ${TABELA}
            (id, organization_id, provider, mode,
             api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active)
          values ('${CONTA_FORMA}', '${ORG_C}', '${provider}', 'teste',
                  decode('41', 'hex'), decode('42', 'hex'), decode('43', 'hex'), '9999', false);
        `),
      ).toThrow();
    }
  });
});

describe("9779 — a sessão não lê nem escreve segredo", () => {
  it("authenticated não tem SELECT nas seis colunas cifradas", () => {
    for (const coluna of CIFRADAS) {
      expect(
        sql(
          `select has_column_privilege('authenticated', '${TABELA}', '${coluna}', 'SELECT');`,
        ),
        `authenticated com SELECT em ${coluna}`,
      ).toBe("f");
    }
  });

  it("authenticated não tem insert, update, delete nem truncate na tabela", () => {
    for (const privilegio of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      expect(
        sql(`select has_table_privilege('authenticated', '${TABELA}', '${privilegio}');`),
        `authenticated com ${privilegio} em organization_payment_gateways`,
      ).toBe("f");
    }
  });

  it("authenticated tem SELECT por coluna só nas colunas sem segredo", () => {
    expect(
      sql(`select has_any_column_privilege('authenticated', '${TABELA}', 'SELECT');`),
    ).toBe("t");
    for (const coluna of COLUNAS_DA_VIEW) {
      expect(
        sql(`select has_column_privilege('authenticated', '${TABELA}', '${coluna}', 'SELECT');`),
        `authenticated sem SELECT em ${coluna}`,
      ).toBe("t");
    }
    expect(
      sql(`select has_column_privilege('authenticated', '${TABELA}', 'webhook_id', 'SELECT');`),
    ).toBe("t");
  });

  it("anon não tem nada na tabela nem na view", () => {
    expect(sql(`select has_table_privilege('anon', '${TABELA}', 'SELECT');`)).toBe("f");
    expect(sql(`select has_table_privilege('anon', '${TABELA}', 'INSERT');`)).toBe("f");
    expect(sql(`select has_table_privilege('anon', '${TABELA}', 'UPDATE');`)).toBe("f");
    expect(sql(`select has_table_privilege('anon', '${TABELA}', 'DELETE');`)).toBe("f");
    expect(sql(`select has_table_privilege('anon', '${TABELA}', 'TRUNCATE');`)).toBe("f");
    expect(sql(`select has_any_column_privilege('anon', '${TABELA}', 'SELECT');`)).toBe("f");
    expect(sql(`select has_table_privilege('anon', '${VIEW}', 'SELECT');`)).toBe("f");
  });

  it("service_role recebe tudo na tabela e lê a view", () => {
    for (const privilegio of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      expect(
        sql(`select has_table_privilege('service_role', '${TABELA}', '${privilegio}');`),
      ).toBe("t");
    }
    expect(sql(`select has_table_privilege('service_role', '${VIEW}', 'SELECT');`)).toBe("t");
  });

  it("não existe policy de escrita para a sessão e a RLS está ligada", () => {
    expect(
      sql(`
        select count(*) from pg_policies
         where schemaname = 'public'
           and tablename = 'organization_payment_gateways'
           and cmd <> 'SELECT';
      `),
    ).toBe("0");
    expect(
      sql(`select relrowsecurity from pg_class where oid = '${TABELA}'::regclass;`),
    ).toBe("t");
  });

  it("a view segura não expõe nenhuma coluna cifrada", () => {
    const colunas = sql(`
      select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'organization_payment_gateways_safe'
       order by ordinal_position;
    `)
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    for (const cifrada of CIFRADAS) {
      expect(colunas, `a view segura expõe ${cifrada}`).not.toContain(cifrada);
    }
    for (const coluna of COLUNAS_DA_VIEW) {
      expect(colunas, `a view segura não tem ${coluna}`).toContain(coluna);
    }
  });

  it("a sessão não consegue ler nem escrever a tabela-base diretamente", () => {
    expect(podeComo("authenticated", USER_A, `select api_key_encrypted from ${TABELA} limit 1;`)).toBe(
      false,
    );
    expect(podeComo("authenticated", USER_A, `select * from ${TABELA} limit 1;`)).toBe(false);
    expect(
      podeComo(
        "authenticated",
        USER_A,
        `insert into ${TABELA}
           (id, organization_id, provider, mode,
            api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active)
         values ${contaNova(CONTA_FORMA, ORG_A, false)};`,
      ),
    ).toBe(false);
    expect(
      podeComo("authenticated", USER_A, `update ${TABELA} set provider = 'outro' where organization_id = '${ORG_A}';`),
    ).toBe(false);
    expect(
      podeComo("authenticated", USER_A, `delete from ${TABELA} where organization_id = '${ORG_A}';`),
    ).toBe(false);
  });

  it("a sessão lê a view da própria empresa (controle positivo)", () => {
    expect(podeComo("authenticated", USER_A, `select * from ${VIEW} limit 1;`)).toBe(true);
    expect(podeComo("authenticated", USER_A, `select provider, api_key_last4 from ${TABELA} limit 1;`)).toBe(
      true,
    );
    expect(podeComo("anon", null, `select * from ${TABELA} limit 1;`)).toBe(false);
    expect(podeComo("anon", null, `select * from ${VIEW} limit 1;`)).toBe(false);
  });
});

describe("9779 — isolamento entre empresas", () => {
  it("membro da empresa A lê a própria conta na view e não lê a da empresa B", () => {
    expect(
      countAs(USER_A, `select count(*) from ${VIEW} where organization_id = '${ORG_A}';`),
    ).toBe(1);
    expect(
      countAs(USER_A, `select count(*) from ${VIEW} where organization_id = '${ORG_B}';`),
    ).toBe(0);
  });

  it("membro da empresa B lê a própria conta na view e não lê a da empresa A", () => {
    expect(
      countAs(USER_B, `select count(*) from ${VIEW} where organization_id = '${ORG_B}';`),
    ).toBe(1);
    expect(
      countAs(USER_B, `select count(*) from ${VIEW} where organization_id = '${ORG_A}';`),
    ).toBe(0);
  });

  it("na tabela-base, a RLS também corta a empresa vizinha nos dois sentidos", () => {
    expect(
      countAs(USER_A, `select count(*) from ${TABELA} where organization_id = '${ORG_A}';`),
    ).toBe(1);
    expect(
      countAs(USER_A, `select count(*) from ${TABELA} where organization_id = '${ORG_B}';`),
    ).toBe(0);
    expect(
      countAs(USER_B, `select count(*) from ${TABELA} where organization_id = '${ORG_B}';`),
    ).toBe(1);
    expect(
      countAs(USER_B, `select count(*) from ${TABELA} where organization_id = '${ORG_A}';`),
    ).toBe(0);
  });
});
