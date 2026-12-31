import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * Migration 9791 — o serviço de login conta as tentativas de senha e de segundo
 * fator por conta. O GoTrue chama `fn_limite_de_tentativas_do_auth` a cada
 * tentativa, com o papel `supabase_auth_admin`, e obedece à resposta.
 */
const PESSOA = "dddddddd-9791-4000-8000-000000000001";
const OUTRA = "dddddddd-9791-4000-8000-000000000002";
const FATOR = "dddddddd-9791-4000-8000-0000000000f1";

const evento = (valid: boolean, tipo: "senha" | "mfa", quem = PESSOA) =>
  JSON.stringify({ user_id: quem, valid, ...(tipo === "mfa" ? { factor_id: FATOR, factor_type: "totp" } : {}) });

const chamada = (json: string) =>
  `set role supabase_auth_admin; select public.fn_limite_de_tentativas_do_auth('${json}'::jsonb)::text;`;

type Resposta = { decision?: string; message?: string; error?: { http_code: number; message: string } };
const tentar = (valid: boolean, tipo: "senha" | "mfa" = "senha", quem = PESSOA): Resposta =>
  JSON.parse(lastLine(sql(chamada(evento(valid, tipo, quem)))));

const errar = (vezes: number, tipo: "senha" | "mfa" = "senha") => {
  const r: (string | undefined)[] = [];
  for (let i = 0; i < vezes; i++) r.push(tentar(false, tipo).decision);
  return r;
};

/** Segundos até o fim do bloqueio, arredondados ao minuto. */
const minutosDeBloqueio = (tipo = "senha") =>
  Number(
    sql(`select coalesce(round(extract(epoch from bloqueado_ate - now()) / 60), 0)
           from public.auth_tentativas where user_id = '${PESSOA}' and tipo = '${tipo}';`),
  );
const falhas = (tipo = "senha") =>
  Number(sql(`select falhas from public.auth_tentativas where user_id = '${PESSOA}' and tipo = '${tipo}';`));
const vencerBloqueio = (tipo = "senha") =>
  sql(`update public.auth_tentativas set bloqueado_ate = now() - interval '1 second'
        where user_id = '${PESSOA}' and tipo = '${tipo}';`);

const RECUSA = { decision: "reject", message: "Invalid login credentials" };

beforeEach(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${PESSOA}', 'tentativas-9791@invariant.test'), ('${OUTRA}', 'outra-9791@invariant.test')
    on conflict (id) do nothing;
    delete from public.auth_tentativas where user_id in ('${PESSOA}', '${OUTRA}');
    delete from public.auth_falhas_de_login where user_id in ('${PESSOA}', '${OUTRA}');
  `);
});

describe("9791 — senha", () => {
  it("cinco falhas bloqueiam a conta por 5 minutos, inclusive para a senha certa", () => {
    expect(errar(5)).toEqual(Array(5).fill("continue"));
    expect(minutosDeBloqueio()).toBe(5);
    expect(tentar(false)).toEqual(RECUSA);
    expect(tentar(true)).toEqual(RECUSA);
  });

  it("a tentativa durante o bloqueio não conta nem o renova", () => {
    errar(5);
    const antes = sql(`select bloqueado_ate from public.auth_tentativas where user_id = '${PESSOA}';`);
    for (let i = 0; i < 10; i++) tentar(false);
    expect(falhas()).toBe(5);
    expect(sql(`select bloqueado_ate from public.auth_tentativas where user_id = '${PESSOA}';`)).toBe(antes);
  });

  it("vencido o prazo, a senha certa entra; da décima falha do dia em diante são 30 minutos", () => {
    errar(5);
    vencerBloqueio();
    expect(tentar(true).decision).toBe("continue");
    for (let i = 0; i < 5; i++) {
      expect(tentar(false).decision).toBe("continue");
      expect(minutosDeBloqueio()).toBe(i < 4 ? 5 : 30);
      vencerBloqueio();
    }
    expect(falhas()).toBe(10);
  });

  it("dia novo recomeça a contagem", () => {
    errar(4);
    sql(`update public.auth_tentativas set dia = dia - 1 where user_id = '${PESSOA}';`);
    tentar(false);
    expect(falhas()).toBe(1);
    expect(minutosDeBloqueio()).toBe(0);
  });

  it("acertar a senha não gasta tentativa, e uma conta não bloqueia a outra", () => {
    for (let i = 0; i < 8; i++) expect(tentar(true).decision).toBe("continue");
    errar(5);
    expect(tentar(true, "senha", OUTRA).decision).toBe("continue");
    // Os dois contadores da mesma pessoa também são separados.
    expect(tentar(true, "mfa").decision).toBe("continue");
  });

  it("tentativas simultâneas: só cinco são conferidas", async () => {
    const rodar = promisify(execFile);
    const respostas = await Promise.all(
      Array.from({ length: 12 }, () =>
        rodar("docker", [
          "exec", process.env.TEST_DB_CONTAINER as string, "psql", "-U", "postgres", "-d", "postgres",
          "-v", "ON_ERROR_STOP=1", "-qtA", "-c", chamada(evento(false, "senha")),
        ]),
      ),
    );
    const decisoes = respostas.map((r) => (JSON.parse(lastLine(r.stdout.trim())) as Resposta).decision);
    expect(decisoes.filter((d) => d === "continue")).toHaveLength(5);
    expect(falhas()).toBe(5);
  });
});

describe("9791 — segundo fator", () => {
  it("três falhas bloqueiam por 1 minuto, com 429 e sem encerrar as sessões da pessoa", () => {
    expect(errar(3, "mfa")).toEqual(Array(3).fill("continue"));
    expect(minutosDeBloqueio("mfa")).toBe(1);
    const r = tentar(true, "mfa");
    expect(r.error?.http_code).toBe(429);
    expect(r.error?.message).toBeTruthy();
    expect(r.decision).toBeUndefined();
  });

  it("quinze falhas no dia bloqueiam até a meia-noite UTC", () => {
    for (let i = 0; i < 5; i++) {
      errar(3, "mfa");
      if (i < 4) vencerBloqueio("mfa");
    }
    expect(falhas("mfa")).toBe(15);
    expect(
      sql(`select bloqueado_ate = ((dia + 1)::timestamp at time zone 'utc')
             from public.auth_tentativas where user_id = '${PESSOA}' and tipo = 'mfa';`),
    ).toBe("t");
  });
});

describe("9791 — quem alcança", () => {
  const como = (papel: string, comando: string) => {
    try {
      sql(`begin; set local role ${papel}; ${comando}; rollback;`);
      return "passou";
    } catch (e) {
      return motivoDoErro(e);
    }
  };

  it.each(["anon", "authenticated", "service_role"])("%s não executa a função", (papel) => {
    expect(como(papel, `select public.fn_limite_de_tentativas_do_auth('${evento(false, "senha")}'::jsonb)`)).toMatch(
      /permission denied for function/,
    );
  });

  it.each(["anon", "authenticated", "supabase_auth_admin"])("%s não lê nem grava a tabela", (papel) => {
    for (const comando of ["select 1 from public.auth_tentativas", "delete from public.auth_tentativas"]) {
      expect(como(papel, comando)).toMatch(/permission denied for table/);
    }
  });

  it("o servidor apaga o contador ao trocar a senha", () => {
    errar(5);
    sql(`set role service_role; delete from public.auth_tentativas where user_id = '${PESSOA}' and tipo = 'senha';`);
    expect(tentar(true).decision).toBe("continue");
  });
});
