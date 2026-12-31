import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

const PESSOA = "dddddddd-9853-4000-8000-000000000001";
const EMAIL = "dona-9853@invariant.test";
const NINGUEM = "ninguem-9853@invariant.test";
const hash = (e: string) => createHash("sha256").update(e).digest("hex");

const falhar = (email: string, vezes = 1, origem = "tela") =>
  lastLine(
    sql(`set role service_role;
         select string_agg(public.fn_registrar_falha_de_login('${email}', '${origem}')::text, ',')
           from generate_series(1, ${vezes});`),
  );
const trancada = (email: string) =>
  sql(`select count(*) from public.auth_falhas_de_login
        where email_hash = '${hash(email)}' and trancada_em is not null;`).trim() === "1";
const pelaPorta = (valid: boolean) =>
  JSON.parse(
    lastLine(
      sql(`set role supabase_auth_admin;
           select public.fn_limite_de_tentativas_do_auth('${JSON.stringify({ user_id: PESSOA, valid })}'::jsonb)::text;`),
    ),
  ) as { decision: string };

beforeEach(() => {
  sql(`
    insert into auth.users (id, email) values ('${PESSOA}', '${EMAIL}') on conflict (id) do nothing;
    delete from public.auth_tentativas where user_id = '${PESSOA}';
    delete from public.auth_falhas_de_login where email_hash in ('${hash(EMAIL)}', '${hash(NINGUEM)}');
  `);
});

describe("9853, a trava longa da conta", () => {
  it("só a 20ª falha tranca, e diz isso uma vez", () => {
    expect(falhar(EMAIL, 19)).toBe(Array(19).fill("false").join(","));
    expect(trancada(EMAIL)).toBe(false);
    expect(falhar(EMAIL, 3)).toBe("true,false,false");
    expect(trancada(EMAIL)).toBe(true);
  });

  it("e-mail sem conta tranca na mesma sequência", () => {
    expect(falhar(NINGUEM, 21)).toBe(falhar(EMAIL, 21));
    expect(trancada(NINGUEM)).toBe(true);
  });

  it("o e-mail com maiúscula e espaço cai na mesma conta", () => {
    falhar(EMAIL, 10);
    falhar(` ${EMAIL.toUpperCase()} `, 10);
    expect(trancada(EMAIL)).toBe(true);
  });

  it("a janela é de 24 horas corridas: falha mais velha não conta", () => {
    falhar(EMAIL, 19);
    sql(`update public.auth_falhas_de_login
            set falhas_na_tela = array(select x - interval '25 hours' from unnest(falhas_na_tela) x)
          where email_hash = '${hash(EMAIL)}';`);
    expect(falhar(EMAIL)).toBe("false");
    expect(sql(`select cardinality(falhas_na_tela) from public.auth_falhas_de_login
                 where email_hash = '${hash(EMAIL)}';`).trim()).toBe("1");
  });

  it("a mesma tentativa vista pela tela e pelo serviço não vale por duas", () => {
    falhar(EMAIL, 10, "tela");
    falhar(EMAIL, 10, "servico");
    expect(trancada(EMAIL)).toBe(false);
  });

  it("trancada, a porta do serviço de login recusa a senha certa; destrancada, aceita", () => {
    falhar(EMAIL, 20);
    expect(pelaPorta(true)).toEqual({ decision: "reject", message: "Invalid login credentials" });
    sql(`set role service_role; delete from public.auth_falhas_de_login where email_hash = '${hash(EMAIL)}';`);
    expect(pelaPorta(true).decision).toBe("continue");
  });

  it("20 falhas direto no serviço trancam também a tela", () => {
    for (let i = 0; i < 20; i++) {
      expect(pelaPorta(false).decision).toBe("continue");
      sql(`update public.auth_tentativas set bloqueado_ate = null where user_id = '${PESSOA}';`);
    }
    expect(trancada(EMAIL)).toBe(true);
  });

  it("contagem vencida é apagada; conta trancada, nunca", () => {
    falhar(NINGUEM, 20);
    falhar(EMAIL, 1);
    sql(`update public.auth_falhas_de_login set atualizada_em = now() - interval '30 days'
          where email_hash in ('${hash(EMAIL)}', '${hash(NINGUEM)}');`);
    falhar("terceiro-9853@invariant.test");
    expect(sql(`select count(*) from public.auth_falhas_de_login where email_hash = '${hash(EMAIL)}';`).trim()).toBe("0");
    expect(trancada(NINGUEM)).toBe(true);
    sql(`delete from public.auth_falhas_de_login where email_hash = '${hash("terceiro-9853@invariant.test")}';`);
  });

  it.each(["anon", "authenticated"])("%s não lê a tabela nem conta falha", (papel) => {
    const como = (comando: string) => {
      try {
        sql(`begin; set local role ${papel}; ${comando}; rollback;`);
        return "passou";
      } catch (e) {
        return motivoDoErro(e);
      }
    };
    for (const comando of [
      "select 1 from public.auth_falhas_de_login",
      "delete from public.auth_falhas_de_login",
      "select public.fn_registrar_falha_de_login('x@y.z', 'tela')",
    ]) {
      expect(como(comando)).toMatch(/permission denied/);
    }
  });
});
