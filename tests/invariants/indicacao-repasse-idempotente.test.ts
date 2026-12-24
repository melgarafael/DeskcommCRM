import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { comoAnon, comoServidor, comoUsuario, criarOrg, criarUsuarios, erroDe, numero, uuid, valor } from "./cobranca-helpers";

/**
 * O REPASSE DA COMISSÃO DE INDICAÇÃO (#6464, saída 2; migration 9802).
 *
 * Marcar um mês grava uma linha em `indicacao_repasses`; o histórico lê de
 * volta; repetir o mesmo (indicadora, competência, MOEDA) NÃO duplica — a chave
 * única parcial `indicacao_repasses_uma_por_mes_e_moeda` é a cerca. Outra moeda
 * no mesmo mês é outra linha. O estorno marca `estornado_em`/`estornado_por`
 * sem apagar a linha original e libera o mês para um lançamento corrigido. O
 * histórico sobrevive à exclusão da empresa indicadora (guarda
 * `indicadora_nome`; `organization_id` vira null) e do usuário que marcou
 * (`marcado_por`/`estornado_por` viram null). A tabela é só do servidor (RLS
 * ligada sem policy; anon/authenticated sem privilégio), como `cobranca_planos`
 * e `efeitos_da_entrada`.
 */

const P = "64640001-0000-4000-8000";
const INDICADORA = uuid(P, 1);
const OUTRA_INDICADORA = uuid(P, 2);
const ESTORNO = uuid(P, 3);
const APAGAVEL = uuid(P, 90);
const ATOR = uuid(P, 11);
const ATOR_APAGAVEL = uuid(P, 12);
const COMPETENCIA = "2026-12";
const TABELA = "public.indicacao_repasses";
const CHAVE = "indicacao_repasses_uma_por_mes_e_moeda";

beforeAll(() => {
  criarUsuarios([
    [ATOR, "repasse-6464@invariant.test"],
    [ATOR_APAGAVEL, "repasse-6464-apagavel@invariant.test"],
  ]);
  criarOrg(INDICADORA, "repasse-6464-indicadora");
  criarOrg(OUTRA_INDICADORA, "repasse-6464-outra");
  criarOrg(ESTORNO, "repasse-6464-estorno");
});

describe("indicacao_repasses — marcar, ler no histórico, moeda na chave e estorno", () => {
  it("⭐ marcar grava valor, moeda, dia, nome e quem marcou; o histórico lê de volta", () => {
    const gravado = valor(comoServidor(`
      with gravada as (
        insert into ${TABELA}
          (organization_id, indicadora_nome, competencia, valor_cents, moeda, pago_em, marcado_por)
        values ('${INDICADORA}', 'Indicadora 6464', '${COMPETENCIA}', 998, 'BRL', '2026-12-10', '${ATOR}')
        returning competencia, valor_cents, moeda, pago_em, marcado_por, indicadora_nome
      )
      select competencia || '|' || valor_cents::text || '|' || moeda || '|' || pago_em::text || '|' || marcado_por::text || '|' || indicadora_nome
        from gravada;
    `));
    expect(gravado).toBe(`2026-12|998|BRL|2026-12-10|${ATOR}|Indicadora 6464`);

    const historico = valor(comoServidor(`
      select competencia || '|' || valor_cents::text || '|' || moeda || '|' || pago_em::text
        from ${TABELA}
       where organization_id = '${INDICADORA}'
       order by competencia desc;
    `));
    expect(historico).toBe("2026-12|998|BRL|2026-12-10");
  });

  it("⭐ repetir o mesmo mês E MOEDA é idempotente pela chave única: 23505, uma linha só e o valor antigo intacto", () => {
    const repetido = erroDe(comoServidor(`
      insert into ${TABELA}
        (organization_id, indicadora_nome, competencia, valor_cents, moeda, pago_em, marcado_por)
      values ('${INDICADORA}', 'Indicadora 6464', '${COMPETENCIA}', 1200, 'BRL', '2027-01-05', '${ATOR}');
    `));
    expect(repetido).toContain("23505");
    expect(repetido).toContain(CHAVE);
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${INDICADORA}' and competencia = '${COMPETENCIA}' and moeda = 'BRL';`)).toBe(1);
    expect(valor(`select valor_cents::text || '|' || pago_em::text from ${TABELA} where organization_id = '${INDICADORA}' and competencia = '${COMPETENCIA}' and moeda = 'BRL';`)).toBe("998|2026-12-10");
  });

  it("⭐ outro mês, outra indicadora e o MESMO mês em OUTRA MOEDA são livres (a chave é a tríade)", () => {
    expect(
      erroDe(comoServidor(`
        insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, pago_em, marcado_por)
        values ('${INDICADORA}', 'Indicadora 6464', '2026-11', 998, '2026-12-01', '${ATOR}');
      `)),
    ).toBe("");
    expect(
      erroDe(comoServidor(`
        insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, pago_em, marcado_por)
        values ('${OUTRA_INDICADORA}', 'Outra 6464', '2026-12', 998, '2026-12-15', '${ATOR}');
      `)),
    ).toBe("");
    expect(
      erroDe(comoServidor(`
        insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, moeda, pago_em, marcado_por)
        values ('${INDICADORA}', 'Indicadora 6464', '2026-12', 1500, 'USD', '2026-12-16', '${ATOR}');
      `)),
    ).toBe("");
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${INDICADORA}' and competencia = '2026-12';`)).toBe(2);
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${OUTRA_INDICADORA}' and competencia = '2026-12';`)).toBe(1);
  });

  it("o CHECK fecha competência, valor, moeda, nome e o par do estorno", () => {
    const casos: ReadonlyArray<readonly [string, string]> = [
      [`insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', 'Outra 6464', '2026-13', 100, '2026-12-01', '${ATOR}')`, "indicacao_repasses_competencia_check"],
      [`insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', 'Outra 6464', '2026-10', 0, '2026-12-01', '${ATOR}')`, "indicacao_repasses_valor_cents_check"],
      [`insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, moeda, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', 'Outra 6464', '2026-10', 100, 'real', '2026-12-01', '${ATOR}')`, "indicacao_repasses_moeda_check"],
      [`insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', '   ', '2026-10', 100, '2026-12-01', '${ATOR}')`, "indicacao_repasses_indicadora_nome_check"],
      [`insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, pago_em, marcado_por, estornado_por) values ('${OUTRA_INDICADORA}', 'Outra 6464', '2026-10', 100, '2026-12-01', '${ATOR}', '${ATOR}')`, "indicacao_repasses_estorno_coerente"],
      [`update ${TABELA} set estornado_por = '${ATOR}' where organization_id = '${INDICADORA}' and competencia = '2026-12' and moeda = 'BRL'`, "indicacao_repasses_estorno_coerente"],
    ];
    for (const [comando, restricao] of casos) {
      const e = erroDe(comando);
      expect(e, restricao).toContain("23514");
      expect(e, restricao).toContain(restricao);
    }
  });

  it("⭐ estorno mantém a linha original, grava quando/quem e libera novo lançamento do mesmo mês e moeda", () => {
    sql(`
      insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, moeda, pago_em, marcado_por)
      values ('${ESTORNO}', 'Estorno 6464', '${COMPETENCIA}', 100, 'BRL', '2026-12-10', '${ATOR}');
      update ${TABELA}
         set estornado_em = '2026-12-20T10:00:00Z', estornado_por = '${ATOR}'
       where organization_id = '${ESTORNO}' and competencia = '${COMPETENCIA}' and moeda = 'BRL' and estornado_em is null;
    `);
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${ESTORNO}';`)).toBe(1);
    expect(valor(`select valor_cents::text || '|' || estornado_por::text from ${TABELA} where organization_id = '${ESTORNO}' and estornado_em is not null;`)).toBe(`100|${ATOR}`);

    expect(
      erroDe(comoServidor(`
        insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, moeda, pago_em, marcado_por)
        values ('${ESTORNO}', 'Estorno 6464', '${COMPETENCIA}', 250, 'BRL', '2026-12-21', '${ATOR}');
      `)),
    ).toBe("");
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${ESTORNO}';`)).toBe(2);
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${ESTORNO}' and estornado_em is null;`)).toBe(1);
    expect(valor(`select valor_cents::text from ${TABELA} where organization_id = '${ESTORNO}' and estornado_em is not null;`)).toBe("100");
  });

  it("⭐ apagar a indicadora NÃO leva os repasses: a linha fica com o nome guardado e organization_id null", () => {
    criarOrg(APAGAVEL, "repasse-6464-apagavel");
    sql(`
      insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, pago_em, marcado_por)
      values ('${APAGAVEL}', 'Apagável 6464', '2026-12', 100, '2026-12-01', '${ATOR}');
      delete from public.organizations where id = '${APAGAVEL}';
    `);
    expect(numero(`select count(*) from ${TABELA} where indicadora_nome = 'Apagável 6464';`)).toBe(1);
    expect(valor(`select coalesce(organization_id::text, 'null') || '|' || indicadora_nome from ${TABELA} where indicadora_nome = 'Apagável 6464';`)).toBe("null|Apagável 6464");
  });

  it("⭐ apagar o usuário que marcou/estornou não apaga o repasse: os campos viram null", () => {
    sql(`
      insert into ${TABELA}
        (organization_id, indicadora_nome, competencia, valor_cents, moeda, pago_em, marcado_por, estornado_em, estornado_por)
      values ('${INDICADORA}', 'Indicadora 6464', '2025-05', 100, 'BRL', '2025-05-10', '${ATOR_APAGAVEL}', '2025-06-01T10:00:00Z', '${ATOR_APAGAVEL}');
      delete from auth.users where id = '${ATOR_APAGAVEL}';
    `);
    expect(numero(`select count(*) from ${TABELA} where organization_id = '${INDICADORA}' and competencia = '2025-05';`)).toBe(1);
    expect(
      valor(`select coalesce(marcado_por::text, 'null') || '|' || coalesce(estornado_por::text, 'null') || '|' || (estornado_em is not null)::text from ${TABELA} where organization_id = '${INDICADORA}' and competencia = '2025-05';`),
    ).toBe("null|null|true");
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
          `insert into ${TABELA} (organization_id, indicadora_nome, competencia, valor_cents, pago_em, marcado_por) values ('${OUTRA_INDICADORA}', 'Outra 6464', '2026-09', 100, '2026-09-01', '${ATOR}')`,
        ),
      ),
    ).toContain("permission denied for table indicacao_repasses");
  });

  it("⭐ com o grant de leitura reintroduzido, a RLS sem policy ainda mostra ZERO linhas", () => {
    expect(numero(`select count(*) from ${TABELA};`)).toBeGreaterThan(0);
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
