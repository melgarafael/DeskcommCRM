/**
 * A CREDENCIAL DO BLING É SERVER-SIDE ONLY — E ISSO SE MEDE (migration 9742).
 *
 * `bling_credentials` guarda o `client_secret` e os tokens do aplicativo OAuth
 * da revenda, cifrados por `fn_encrypt_oauth`. A anon key vai para o browser;
 * se o PostgREST servisse esta tabela, qualquer sessão autenticada leria o
 * material cifrado e ficaria a um `fn_decrypt_oauth` de distância do segredo.
 *
 * Mesmo desenho e mesma régua de `credencial-de-mapas-e-server-side.test.ts`:
 * RLS ligada, zero policies, grants revogados — e aqui se mede PRIVILÉGIO e
 * COMPORTAMENTO (`permission denied`), porque com RLS sem policy `anon` já
 * receberia zero linhas mesmo com o grant de volta, e contar linhas não veria.
 * Por isso a prova fica em `PROVA_PROPRIA`, não em `TABLES`.
 */
import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const TABELA = "bling_credentials";

function erroSob(papel: string, comando: string): string | null {
  try {
    sql(`set role ${papel};\n${comando};\nreset role;`);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

function privilegiosDe(papel: string): string {
  return sql(`
    select coalesce(string_agg(distinct privilege_type, ',' order by privilege_type), 'NENHUM')
      from information_schema.role_table_grants
     where table_schema = 'public' and table_name = '${TABELA}' and grantee = '${papel}';
  `).trim();
}

describe("o PostgREST não serve a credencial do Bling", () => {
  it("a tabela EXISTE no baseline — controle positivo da sonda", () => {
    const existe = sql(`
      select count(*) from information_schema.tables where table_schema = 'public' and table_name = '${TABELA}';
    `).trim();
    expect(existe, "a 9742 não chegou ao baseline — o kit self-host não cria a tabela").toBe("1");
  });

  it("`anon`, `authenticated` e `public` não têm privilégio NENHUM", () => {
    expect(privilegiosDe("anon")).toBe("NENHUM");
    expect(privilegiosDe("authenticated")).toBe("NENHUM");
    expect(privilegiosDe("public")).toBe("NENHUM");
  });

  it("`service_role` CONTINUA com privilégio — controle positivo do papel que usa", () => {
    const p = privilegiosDe("service_role");
    for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE"]) expect(p).toContain(priv);
  });

  it("ler e apagar sob `anon`/`authenticated` é BARRADO — permission denied, não zero linhas", () => {
    for (const papel of ["anon", "authenticated"]) {
      const leitura = erroSob(papel, `select client_secret_enc from public.${TABELA}`);
      expect(leitura, `\`${papel}\` leu a tabela SEM erro — a credencial está exposta`).not.toBeNull();
      expect(leitura).toContain("permission denied");

      const remocao = erroSob(papel, `delete from public.${TABELA}`);
      expect(remocao, `\`${papel}\` apagou a tabela SEM erro — a credencial está exposta`).not.toBeNull();
      expect(remocao).toContain("permission denied");
    }
  });

  it("`service_role` lê a tabela — controle positivo de comportamento", () => {
    const erro = erroSob("service_role", `select count(*) from public.${TABELA}`);
    expect(erro).toBeNull();
  });

  it("RLS ligada e nenhuma policy", () => {
    expect(sql(`select relrowsecurity from pg_class where oid = 'public.${TABELA}'::regclass;`).trim()).toBe("t");
    expect(
      sql(`select count(*) from pg_policies where schemaname = 'public' and tablename = '${TABELA}';`).trim(),
    ).toBe("0");
  });

  it("`organization_id` NOT NULL com FK em cascata, e uma linha por organização", () => {
    expect(
      sql(`
        select is_nullable from information_schema.columns
         where table_schema = 'public' and table_name = '${TABELA}' and column_name = 'organization_id';
      `).trim(),
    ).toBe("NO");
    expect(
      sql(`
        select confdeltype from pg_constraint
         where conrelid = 'public.${TABELA}'::regclass and contype = 'f'
           and confrelid = 'public.organizations'::regclass;
      `).trim(),
    ).toBe("c");
    expect(
      sql(`
        select count(*) from pg_indexes
         where schemaname = 'public' and tablename = '${TABELA}'
           and indexdef ilike '%unique%(organization_id)%';
      `).trim(),
    ).toBe("1");
  });
});
