import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { comoAnon, comoServidor, comoUsuario, criarOrg, criarUsuarios, erroDe, numero, uuid, valor } from "./cobranca-helpers";

/**
 * O REPASSE DA COMISSÃO DE INDICAÇÃO (#6464, saída 2; migration 9749).
 *
 * Marcar um mês grava uma linha em `indicacao_repasses`; o histórico lê de
 * volta; repetir o mesmo (indicadora, competência) NÃO duplica — a chave única
 * `indicacao_repasses_uma_por_mes` é a cerca. A tabela é só do servidor (RLS
 * ligada sem policy; anon/authenticated sem privilégio), como `cobranca_planos`
 * e `efeitos_da_entrada`.
 */

const P = "64640001-0000-4000-8000";
const INDICADORA = uuid(P, 1);
const OUTRA_INDICADORA = uuid(P, 2);
const ATOR = uuid(P, 11);
const COMPETENCIA = "2026-12";
const TABELA = "public.indicacao_repasses";

beforeAll(() => {
  criarUsuarios([[ATOR, "repasse-6464@invariant.test"]]);
  criarOrg(INDICADORA, "repasse-6464-indicadora");
  criarOrg(OUTRA_INDICADORA, "repasse-6464-outra");
});

describe("indicacao_repasses — marcar, ler no histórico e repetir", () => {
  it("⭐ marcar grava valor, moeda, dia e quem marcou; o histórico lê de volta", () => {
    const gravado = valor(comoServidor(`
      with gravada as (
        insert into ${TABELA}
          (organization_id, competencia, valor_cents, moeda, pago_em, marcado_por)
        values ('${INDICADORA}', '${COMPETENCIA}', 998, 'BRL', '2026-12-10', '${ATOR}')
        returning competencia, valor_cents, moeda, pago_em, marcado_por
      )
      select competencia || '|' || valor_cents::text || '|' || moeda || '|' || pago_em::text || '|' || marcado_por::text
        from gravada;
    `));
    expect(gravado).toBe(`2026-12|998|BRL|2026-12-10|${ATOR}`);

    const historico = valor(comoServidor(`
      select competencia || '|' || valor_cents::text || '|' || moeda || '|' || pago_em::text
        from ${TABELA}
       where organization_id = '${INDICADORA}'
       order by competencia desc;
    `));
    expect(historico).toBe("2026-12|998|BRL|2026-12-10");
  });

  it("⭐ repetir o mesmo mês é idempotente pela chave única: 23505, uma linha só e o valor antigo intacto", () => {
    const repetido = erroDe(comoServidor(`
      insert into ${TABELA}
        (organization_id, competencia, valor_cents, moeda, pago_em, marcado_por)
      values ('${INDICADORA}', '${COMPETENCIA}', 1200, 'BRL', '2027-01-05', '${ATOR}');
    `));
    expect(repetido).toContain("23505");
    expect(repetido).toContain("indicacao_repasses_uma_por_mes");
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${INDICADORA}' and competencia = '${COMPETENCIA}';`)).toBe(1);
    expect(valor(`select valor_cents::text || '|' || pago_em::text from ${TABELA} where organization_id = '${INDICADORA}' and competencia = '${COMPETENCIA}';`)).toBe("998|2026-12-10");
  });

  it("outro mês da mesma indicadora e outra indicadora no mesmo mês são livres (a chave é o par)", () => {
    expect(
      erroDe(comoServidor(`
        insert into ${TABELA} (organization_id, competencia, valor_cents, pago_em, marcado_por)
        values ('${INDICADORA}', '2026-11', 998, '2026-12-01', '${ATOR}');
      `)),
    ).toBe("");
    expect(
      erroDe(comoServidor(`
        insert into ${TABELA} (organization_id, competencia, valor_cents, pago_em, marcado_por)
        values ('${OUTRA_INDICADORA}', '2026-12', 998, '2026-12-15', '${ATOR}');
      `)),
    ).toBe("");
    expect(numero(`select count(*) from ${TABELA};`)).toBe(3);
  });

  it("o CHECK fecha competência, valor e moeda", () => {
    const casos: ReadonlyArray<readonly [string, string]> = [
      [`insert into ${TABELA} (organization_id, competencia, valor_cents, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', '2026-13', 100, '2026-12-01', '${ATOR}')`, "indicacao_repasses_competencia_check"],
      [`insert into ${TABELA} (organization_id, competencia, valor_cents, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', '2026-10', 0, '2026-12-01', '${ATOR}')`, "indicacao_repasses_valor_cents_check"],
      [`insert into ${TABELA} (organization_id, competencia, valor_cents, moeda, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', '2026-10', 100, 'real', '2026-12-01', '${ATOR}')`, "indicacao_repasses_moeda_check"],
    ];
    for (const [comando, restricao] of casos) {
      const e = erroDe(comando);
      expect(e, restricao).toContain("23514");
      expect(e, restricao).toContain(restricao);
    }
  });

  it("apagar a indicadora leva os repasses junto (on delete cascade)", () => {
    const apagavel = uuid(P, 90);
    criarOrg(apagavel, "repasse-6464-apagavel");
    sql(`
      insert into ${TABELA} (organization_id, competencia, valor_cents, pago_em, marcado_por)
      values ('${apagavel}', '2026-12', 100, '2026-12-01', '${ATOR}');
      delete from public.organizations where id = '${apagavel}';
    `);
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${apagavel}';`)).toBe(0);
  });
});

describe("indicacao_repasses — só o service_role", () => {
  it("RLS ligada e NENHUMA policy", () => {
    expect(valor(`select relrowsecurity::text from pg_class where oid = '${TABELA}'::regclass;`)).toBe("true");
    expect(numero(`select count(*) from pg_policy where polrelid = '${TABELA}'::regclass;`)).toBe(0);
  });

  it("⭐ anon e authenticated não leem nem escrevem; service_role lê e grava", () => {
    for (const [papel, privilegio] of [
      ["anon", "select"],
      ["authenticated", "select"],
      ["authenticated", "insert"],
      ["authenticated", "update"],
      ["authenticated", "delete"],
    ] as const) {
      expect(valor(`select has_table_privilege('${papel}', '${TABELA}', '${privilegio}')::text;`), `${papel}:${privilegio}`).toBe("false");
    }
    for (const privilegio of ["select", "insert", "update", "delete"] as const) {
      expect(valor(`select has_table_privilege('service_role', '${TABELA}', '${privilegio}')::text;`), `service_role:${privilegio}`).toBe("true");
    }

    expect(erroDe(comoAnon(`select count(*) from ${TABELA}`))).toContain("permission denied for table indicacao_repasses");
    expect(
      erroDe(
        comoUsuario(
          ATOR,
          `insert into ${TABELA} (organization_id, competencia, valor_cents, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', '2026-09', 100, '2026-09-01', '${ATOR}')`,
        ),
      ),
    ).toContain("permission denied for table indicacao_repasses");
  });

  it("⭐ com o grant de leitura reintroduzido, a RLS sem policy ainda mostra ZERO linhas", () => {
    expect(numero(`select count(*) from ${TABELA};`)).toBe(3);
    const saida = sql(`
      begin;
      grant select on ${TABELA} to authenticated;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ATOR}","role":"authenticated"}', true);
      select count(*) from ${TABELA};
      rollback;
    `);
    const numeros = saida
      .split("\n")
      .filter((linha) => /^\d+$/.test(linha))
      .map(Number);
    expect(numeros.at(-1)).toBe(0);
  });
});
