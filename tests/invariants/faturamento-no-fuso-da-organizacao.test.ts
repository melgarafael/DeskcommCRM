import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * FATURAMENTO — o dia de uma venda é o dia da ORGANIZAÇÃO (#5904).
 *
 * ## O defeito que este arquivo prende
 *
 * `fn_relatorio_financeiro` classificava a comanda com `finalized_at::date`, e
 * esse `::date` acontece no fuso da SESSÃO do Postgres. Numa instalação cujo
 * servidor roda em UTC (o caso de qualquer VPS), uma venda das 23:30 em São
 * Paulo cai em `2026-12-01` — véspera de mês novo — e o fechamento de novembro
 * perde a venda, enquanto o de dezembro ganha uma que não é dele. Trocar o
 * `timezone` da sessão movia a MESMA venda de volta, com as mesmas datas
 * pedidas: o número do relatório dependia de configuração de servidor.
 *
 * ## A régua
 *
 * O dia de negócio é o dia CIVIL no fuso declarado da organização
 * (`organizations.timezone`), que é a mesma régua que a tela de Faturamento já
 * usa para escolher as datas do período (#2943). O fuso do processo não entra
 * na conta — nem o `TZ` do Node, nem o `TimeZone` da sessão do banco.
 *
 * ## O que cada caso mede
 *
 * - 23:30 do último dia do mês FICA no mês; 00:30 do primeiro dia entra no mês
 *   novo. Medido com a sessão em UTC, que é onde o defeito aparecia.
 * - A sessão em outros fusos (Tóquio e Kiritimati, +14) devolve o MESMO
 *   relatório: é a prova de que o fuso do servidor saiu da conta.
 * - Organização em outro fuso não herda o do servidor: a comanda das 23:30 em
 *   Tóquio é de 30/11 mesmo com a sessão em UTC, e a das 00:30 em Tóquio é de
 *   01/12 — as duas datas que o UTC diria ao contrário.
 * - Horário de verão: no dia em que o relógio de Nova York atrasa, o dia tem 25
 *   horas e 01:30 acontece DUAS vezes. As duas continuam sendo 01/11, e a das
 *   23:30 (já em EST) também — nenhuma venda some nem muda de dia.
 *
 * - Volume: 1.000 vendas numa organização e o relatório do ano inteiro com
 *   `statement_timeout` de 2 s. A primeira versão da correção resolvia o fuso
 *   POR VENDA (uma consulta a `pg_timezone_names`, ~25 ms cada) e levava
 *   dezenas de segundos; o `authenticated` corta em 8 s, e a tela de
 *   Faturamento deixaria de abrir. O fuso tem de ser resolvido uma vez.
 *
 * Valores distintos de propósito (12500, 7777, 2000, 3000, 1000..5000): soma
 * errada não coincide com soma certa, e a mensagem do vermelho diz qual venda
 * foi para o dia errado.
 */

const ORG_SP = "5904a000-0000-4000-8000-000000000001";
const ORG_TOKYO = "5904a000-0000-4000-8000-000000000002";
const ORG_NY = "5904a000-0000-4000-8000-000000000003";
const ORG_VOLUME = "5904a000-0000-4000-8000-000000000004";
const USER = "5904a111-0000-4000-8000-000000000001";

const CONTA_SP = "5904a222-0000-4000-8000-000000000001";
const CONTA_TOKYO = "5904a222-0000-4000-8000-000000000002";
const CONTA_NY = "5904a222-0000-4000-8000-000000000003";
const CONTA_VOLUME = "5904a222-0000-4000-8000-000000000004";
const PIX_SP = "5904a333-0000-4000-8000-000000000001";
const PIX_TOKYO = "5904a333-0000-4000-8000-000000000002";
const PIX_NY = "5904a333-0000-4000-8000-000000000003";
const PIX_VOLUME = "5904a333-0000-4000-8000-000000000004";
const VENDAS_EM_VOLUME = 1000;

type Totais = {
  comandas_finalizadas: number;
  faturado_cents: number;
};
type Relatorio = Totais & { de: string; ate: string };

/**
 * Chama a função como `authenticated` com as claims da pessoa, na sessão
 * aberta com o `TimeZone` pedido. O `set time zone` vem ANTES do `set role`
 * porque é ele que simula o servidor — em UTC, em Tóquio ou em qualquer outro.
 * `limite`, quando vem, é o `statement_timeout` da sessão.
 */
function relatorio(
  org: string,
  [de, ate]: readonly [string, string],
  fusoDaSessao: string,
  limite?: string,
): Relatorio {
  const out = sql(`
    ${limite ? `set statement_timeout = '${limite}';` : ""}
    set time zone '${fusoDaSessao}';
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${USER}"}', false);
    select public.fn_relatorio_financeiro('${org}'::uuid, '${de}'::date, '${ate}'::date)::text;
  `);
  return JSON.parse(lastLine(out)) as Relatorio;
}

beforeAll(() => {
  // O módulo financeiro instalado ANTES de semear: `sales` nasce na
  // provisionadora (ADR-0002 D2/D3), não no baseline.
  sql("select public.fn_financeiro_provisionar();");
  sql(`
    insert into auth.users (id, email) values
      ('${USER}', 'faturamento-fuso@invariant.test')
      on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name, timezone) values
      ('${ORG_SP}',    'fuso-sp',    'Fuso Sao Paulo', 'Fuso SP',    'America/Sao_Paulo'),
      ('${ORG_TOKYO}', 'fuso-tokyo', 'Fuso Toquio',    'Fuso Toquio', 'Asia/Tokyo'),
      ('${ORG_NY}',    'fuso-ny',    'Fuso Nova York', 'Fuso NY',    'America/New_York'),
      ('${ORG_VOLUME}', 'fuso-volume', 'Fuso Volume',  'Fuso Volume', 'America/Sao_Paulo')
      on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${USER}', '${ORG_SP}',    'manager', now()),
      ('${USER}', '${ORG_TOKYO}', 'manager', now()),
      ('${USER}', '${ORG_NY}',    'manager', now()),
      ('${USER}', '${ORG_VOLUME}', 'manager', now())
      on conflict do nothing;

    insert into public.financial_accounts (id, organization_id, name) values
      ('${CONTA_SP}',    '${ORG_SP}',    'Caixa SP'),
      ('${CONTA_TOKYO}', '${ORG_TOKYO}', 'Caixa Toquio'),
      ('${CONTA_NY}',    '${ORG_NY}',    'Caixa NY'),
      ('${CONTA_VOLUME}', '${ORG_VOLUME}', 'Caixa Volume')
      on conflict (id) do nothing;

    insert into public.payment_methods (id, organization_id, name, account_id) values
      ('${PIX_SP}',    '${ORG_SP}',    'Pix', '${CONTA_SP}'),
      ('${PIX_TOKYO}', '${ORG_TOKYO}', 'Pix', '${CONTA_TOKYO}'),
      ('${PIX_NY}',    '${ORG_NY}',    'Pix', '${CONTA_NY}'),
      ('${PIX_VOLUME}', '${ORG_VOLUME}', 'Pix', '${CONTA_VOLUME}')
      on conflict (id) do nothing;

    -- Inseridas DIRETO: o que se mede é a conta do relatório, e passar por
    -- fn_finalizar_comanda amarraria a semente à evolução dela.
    --
    -- São Paulo (UTC-3, sem horário de verão): a das 23:30 é 01/12 em UTC.
    insert into public.sales
      (id, organization_id, number, payment_method_id, status, total_cents, currency, finalized_at) values
      ('5904a444-0000-4000-8000-000000000001', '${ORG_SP}', 1, '${PIX_SP}', 'finalized', 12500, 'BRL',
       '2026-11-30T23:30:00-03:00'),
      ('5904a444-0000-4000-8000-000000000002', '${ORG_SP}', 2, '${PIX_SP}', 'finalized',  7777, 'BRL',
       '2026-12-01T00:30:00-03:00'),

      -- Tóquio (UTC+9): as MESMAS horas de parede, dois dias à frente do UTC.
      ('5904a444-0000-4000-8000-000000000003', '${ORG_TOKYO}', 1, '${PIX_TOKYO}', 'finalized',  2000, 'BRL',
       '2026-11-30T23:30:00+09:00'),
      ('5904a444-0000-4000-8000-000000000004', '${ORG_TOKYO}', 2, '${PIX_TOKYO}', 'finalized',  3000, 'BRL',
       '2026-12-01T00:30:00+09:00'),

      -- Nova York: o dia em que o relógio atrasa (01/11/2026, 25 horas).
      -- 01:30 acontece uma vez em EDT (-04) e outra em EST (-05).
      ('5904a444-0000-4000-8000-000000000005', '${ORG_NY}', 1, '${PIX_NY}', 'finalized', 1000, 'BRL',
       '2026-11-01T00:30:00-04:00'),
      ('5904a444-0000-4000-8000-000000000006', '${ORG_NY}', 2, '${PIX_NY}', 'finalized', 2000, 'BRL',
       '2026-11-01T01:30:00-04:00'),
      ('5904a444-0000-4000-8000-000000000007', '${ORG_NY}', 3, '${PIX_NY}', 'finalized', 3000, 'BRL',
       '2026-11-01T01:30:00-05:00'),
      ('5904a444-0000-4000-8000-000000000008', '${ORG_NY}', 4, '${PIX_NY}', 'finalized', 4000, 'BRL',
       '2026-11-01T23:30:00-05:00'),
      ('5904a444-0000-4000-8000-000000000009', '${ORG_NY}', 5, '${PIX_NY}', 'finalized', 5000, 'BRL',
       '2026-11-02T23:30:00-05:00')
      on conflict (id) do nothing;

    -- Volume: uma venda a cada 5 horas a partir de 01/06, todas dentro de 2026
    -- no fuso de São Paulo (a última cai em 26/12).
    insert into public.sales
      (id, organization_id, number, payment_method_id, status, total_cents, currency, finalized_at)
    select gen_random_uuid(), '${ORG_VOLUME}', g, '${PIX_VOLUME}', 'finalized', 100, 'BRL',
           '2026-06-01T12:00:00-03:00'::timestamptz + g * interval '5 hours'
      from generate_series(1, ${VENDAS_EM_VOLUME}) g
     where not exists (select 1 from public.sales where organization_id = '${ORG_VOLUME}');
  `);
});

describe("#5904 — a virada do mês no fuso da organização", () => {
  it("a venda das 23:30 do último dia fica em novembro, com a sessão em UTC", () => {
    const novembro = relatorio(ORG_SP, ["2026-11-30", "2026-11-30"], "UTC");
    expect(novembro).toMatchObject({ de: "2026-11-30", ate: "2026-11-30" });
    expect(novembro.comandas_finalizadas).toBe(1);
    expect(novembro.faturado_cents).toBe(12500);
  });

  it("e não aparece em dezembro: o dia seguinte é o dia seguinte", () => {
    const dezembro = relatorio(ORG_SP, ["2026-12-01", "2026-12-01"], "UTC");
    expect(dezembro.comandas_finalizadas).toBe(1);
    expect(dezembro.faturado_cents).toBe(7777);
  });

  it("a venda das 00:30 do primeiro dia fica no mês novo", () => {
    const novembro = relatorio(ORG_SP, ["2026-11-30", "2026-11-30"], "UTC");
    expect(novembro.faturado_cents).toBe(12500);
    const dezembro = relatorio(ORG_SP, ["2026-12-01", "2026-12-01"], "UTC");
    expect(dezembro.faturado_cents).toBe(7777);
  });

  it("o fuso do SERVIDOR não decide: Tóquio (+9) e Kiritimati (+14) dão o mesmo número", () => {
    for (const fusoDaSessao of ["UTC", "Asia/Tokyo", "Pacific/Kiritimati", "America/New_York"]) {
      const novembro = relatorio(ORG_SP, ["2026-11-30", "2026-11-30"], fusoDaSessao);
      const dezembro = relatorio(ORG_SP, ["2026-12-01", "2026-12-01"], fusoDaSessao);
      expect(
        { sessao: fusoDaSessao, novembro: novembro.faturado_cents, dezembro: dezembro.faturado_cents },
      ).toEqual({ sessao: fusoDaSessao, novembro: 12500, dezembro: 7777 });
    }
  });

  it("organização em outro fuso não herda o do servidor", () => {
    // Em UTC, a das 23:30 em Tóquio é 30/11 às 14:30Z (mesmo dia) e a das
    // 00:30 é 30/11 às 15:30Z — o UTC jogaria as DUAS em 30/11.
    const novembro = relatorio(ORG_TOKYO, ["2026-11-30", "2026-11-30"], "UTC");
    const dezembro = relatorio(ORG_TOKYO, ["2026-12-01", "2026-12-01"], "UTC");
    expect(novembro.faturado_cents).toBe(2000);
    expect(dezembro.faturado_cents).toBe(3000);
  });

  it("horário de verão não perde nem duplica o dia (Nova York, 25 horas em 01/11)", () => {
    const primeiro = relatorio(ORG_NY, ["2026-11-01", "2026-11-01"], "UTC");
    // 00:30 EDT + 01:30 EDT + 01:30 EST (a hora repetida) + 23:30 EST.
    expect(primeiro.comandas_finalizadas).toBe(4);
    expect(primeiro.faturado_cents).toBe(10000);

    const segundo = relatorio(ORG_NY, ["2026-11-02", "2026-11-02"], "UTC");
    expect(segundo.comandas_finalizadas).toBe(1);
    expect(segundo.faturado_cents).toBe(5000);
  });
});

describe("#5904 — o relatório abre com volume", () => {
  it(`${VENDAS_EM_VOLUME} vendas cabem num statement_timeout de 2 s: o fuso é resolvido uma vez, não por venda`, () => {
    const ano = relatorio(ORG_VOLUME, ["2026-01-01", "2026-12-31"], "UTC", "2s");
    expect(ano.comandas_finalizadas).toBe(VENDAS_EM_VOLUME);
    expect(ano.faturado_cents).toBe(VENDAS_EM_VOLUME * 100);
  });
});
