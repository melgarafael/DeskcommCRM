import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * CAIXA AUTOMÁTICO — a comanda, o estorno e a baixa de parcela caem no dia da
 * ORGANIZAÇÃO, não no dia do servidor (#6240).
 *
 * O relatório já punha a VENDA no dia civil da organização (`organizations.timezone`,
 * #5930/#5904), mas o caixa que a venda gera nascia com `entry_date` no
 * `default current_date` da coluna — o dia da SESSÃO do Postgres. Numa VPS em
 * UTC, uma comanda finalizada às 19:46 UTC de 14/12 numa organização em
 * Pacific/Auckland (08:46 de 15/12 lá) aparecia em 15/12 no bloco de vendas e
 * o dinheiro caía em 14/12 no bloco de caixa.
 *
 * Saída 1 (a menor): as três entradas automáticas gravam `entry_date` pelo dia
 * civil da organização no instante do evento, pela régua de
 * `fn_dia_civil_da_organizacao`. O default da coluna não muda, data escolhida à
 * mão continua sendo respeitada e o histórico não é reescrito.
 */

const ORG_AUCKLAND = "6240a000-0000-4000-8000-000000000001";
const ORG_DINAMICA = "6240a000-0000-4000-8000-000000000002";
const ORG_INVALIDA = "6240a000-0000-4000-8000-000000000003";
const ORG_VAZIA = "6240a000-0000-4000-8000-000000000004";
const ORG_ABREVIACAO = "6240a000-0000-4000-8000-000000000005";
const USER = "6240a111-0000-4000-8000-000000000001";

const CONTA_AUCK = "6240a222-0000-4000-8000-000000000001";
const CONTA_DIN = "6240a222-0000-4000-8000-000000000002";
const FORMA_AUCK = "6240a333-0000-4000-8000-000000000001";
const FORMA_DIN = "6240a333-0000-4000-8000-000000000002";

const CONTRATO_AUCK = "6240a444-0000-4000-8000-000000000001";
const CONTRATO_DIN = "6240a444-0000-4000-8000-000000000002";
const PARCELA_DIN = "6240a555-0000-4000-8000-000000000001";

const VENDA_RELATORIO = "6240a666-0000-4000-8000-000000000001";
const VENDA_CAIXA = "6240a666-0000-4000-8000-000000000002";
const VENDA_ESTORNO = "6240a666-0000-4000-8000-000000000003";

const COMO_MANAGER = `
  set role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${USER}","role":"authenticated"}', false);
`;

/**
 * Numa transação em UTC, escolhe para a ORG_DINAMICA um fuso cujo dia civil é
 * garantidamente DIFERENTE do dia UTC no instante `now()` da transação. Como a
 * escolha e o evento usam o mesmo `now()` transacional, o caso nunca coincide
 * com o `current_date` da sessão — não depende da hora em que o teste roda.
 * Pacific/Kiritimati é UTC+14 e Etc/GMT+12 é UTC-12: um dos dois está sempre
 * no dia vizinho.
 */
const FUSO_VIZINHO = `
  update public.organizations
     set timezone = case when extract(hour from now() at time zone 'UTC') < 12
                         then 'Etc/GMT+12' else 'Pacific/Kiritimati' end
   where id = '${ORG_DINAMICA}';
`;

/** Data do lançamento, data local do paid_at na organização e se iguala o current_date UTC. */
type DatasDoCaixa = { entrada: string; local: string; igualUtc: boolean };

function datasDoCaixa(entradaId: string): DatasDoCaixa {
  const linha = lastLine(
    sql(`
      set time zone 'UTC';
      select to_char(fe.entry_date, 'YYYY-MM-DD') || '|' ||
             to_char((fe.paid_at at time zone o.timezone)::date, 'YYYY-MM-DD') || '|' ||
             (fe.entry_date = current_date)::text
        from public.financial_entries fe
        join public.organizations o on o.id = fe.organization_id
       where fe.id = '${entradaId}';
    `),
  );
  const [entrada, local, igual] = linha.split("|");
  if (!entrada || !local || !igual) throw new Error(`linha inesperada: ${linha}`);
  return { entrada, local, igualUtc: igual === "true" };
}

function idDoLancamentoDaVenda(venda: string, origem: string): string {
  return lastLine(
    sql(`
      select id from public.financial_entries
       where sale_id = '${venda}' and origin = '${origem}'
       order by created_at desc;
    `),
  );
}

beforeAll(() => {
  // Os módulos financeiro e honorários instalados antes de semear: as tabelas
  // deles nascem nas provisionadoras (ADR-0002 D2/D3), não no baseline.
  sql(`
    select public.fn_financeiro_provisionar();
    select public.fn_honorarios_provisionar();

    insert into auth.users (id, email) values
      ('${USER}', 'caixa-fuso-6240@invariant.test')
      on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name, timezone) values
      ('${ORG_AUCKLAND}', 'caixa-6240-auckland', 'Caixa 6240 Auckland', 'Caixa Auckland', 'Pacific/Auckland'),
      ('${ORG_DINAMICA}', 'caixa-6240-dinamica', 'Caixa 6240 Dinamica', 'Caixa Dinamica', 'America/Sao_Paulo'),
      ('${ORG_INVALIDA}', 'caixa-6240-invalida', 'Caixa 6240 Invalida', 'Caixa Invalida', 'Fuso/QueNaoExiste'),
      ('${ORG_VAZIA}', 'caixa-6240-vazia', 'Caixa 6240 Vazia', 'Caixa Vazia', ''),
      ('${ORG_ABREVIACAO}', 'caixa-6240-abreviacao', 'Caixa 6240 Abreviacao', 'Caixa Abreviacao', 'JST')
      on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${USER}', '${ORG_AUCKLAND}', 'manager', now()),
      ('${USER}', '${ORG_DINAMICA}', 'manager', now())
      on conflict do nothing;

    insert into public.financial_accounts (id, organization_id, name) values
      ('${CONTA_AUCK}', '${ORG_AUCKLAND}', 'Caixa Auckland'),
      ('${CONTA_DIN}', '${ORG_DINAMICA}', 'Caixa Dinamica')
      on conflict (id) do nothing;

    insert into public.payment_methods (id, organization_id, name, account_id, is_active) values
      ('${FORMA_AUCK}', '${ORG_AUCKLAND}', 'Pix Auckland', '${CONTA_AUCK}', true),
      ('${FORMA_DIN}', '${ORG_DINAMICA}', 'Pix Dinamica', '${CONTA_DIN}', true)
      on conflict (id) do nothing;

    insert into public.honorarios_contratos (id, organization_id, modelo, valor_fixo_cents) values
      ('${CONTRATO_AUCK}', '${ORG_AUCKLAND}', 'fixo', 300000),
      ('${CONTRATO_DIN}', '${ORG_DINAMICA}', 'fixo', 300000)
      on conflict (id) do nothing;

    insert into public.honorarios_parcelas (id, organization_id, contrato_id, numero, vencimento, valor_cents) values
      ('${PARCELA_DIN}', '${ORG_DINAMICA}', '${CONTRATO_DIN}', 1, '2026-12-15', 130000)
      on conflict (id) do nothing;

    -- Venda fixa do caso do relatório: 19:46 UTC de 14/12 = 08:46 de 15/12 em Auckland.
    insert into public.sales
      (id, organization_id, number, payment_method_id, status, total_cents, currency, finalized_at) values
      ('${VENDA_RELATORIO}', '${ORG_AUCKLAND}', 1, '${FORMA_AUCK}', 'finalized', 14350, 'BRL',
       '2026-12-14T19:46:00+00:00')
      on conflict (id) do nothing;

    -- Comandas abertas para os caminhos automáticos (finalização, estorno e o
    -- caixa da comanda).
    insert into public.sales
      (id, organization_id, number, payment_method_id, status, total_cents, currency) values
      ('${VENDA_CAIXA}', '${ORG_DINAMICA}', 1, '${FORMA_DIN}', 'open', 0, 'BRL'),
      ('${VENDA_ESTORNO}', '${ORG_DINAMICA}', 2, '${FORMA_DIN}', 'open', 0, 'BRL')
      on conflict (id) do nothing;

    insert into public.sale_items
      (id, organization_id, sale_id, description, attendant_user_id,
       quantity, unit_price_cents, total_cents, commission_percent) values
      ('6240a777-0000-4000-8000-000000000001', '${ORG_DINAMICA}', '${VENDA_CAIXA}',
       'Servico', '${USER}', 1, 14350, 14350, 0),
      ('6240a777-0000-4000-8000-000000000002', '${ORG_DINAMICA}', '${VENDA_ESTORNO}',
       'Servico', '${USER}', 1, 14350, 14350, 0)
      on conflict (id) do nothing;
  `);
});

describe("#6240 — a régua do dia civil da organização", () => {
  it("Auckland: 19:46 UTC de 14/12 já é 15/12 lá, e 10:59 UTC ainda é 14/12", () => {
    expect(
      lastLine(
        sql(`
          select to_char(public.fn_dia_civil_da_organizacao(
            '${ORG_AUCKLAND}'::uuid, '2026-12-14T19:46:00+00:00'::timestamptz), 'YYYY-MM-DD');
        `),
      ),
    ).toBe("2026-12-15");

    expect(
      lastLine(
        sql(`
          select to_char(public.fn_dia_civil_da_organizacao(
            '${ORG_AUCKLAND}'::uuid, '2026-12-14T10:59:59+00:00'::timestamptz), 'YYYY-MM-DD');
        `),
      ),
    ).toBe("2026-12-14");
  });

  it("fuso vazio, inválido ou organização inexistente cai em America/Sao_Paulo", () => {
    // 01:30 UTC de 15/12 é 22:30 de 14/12 em São Paulo (UTC-3).
    for (const org of [ORG_INVALIDA, ORG_VAZIA, "6240a999-0000-4000-8000-000000000999"]) {
      expect(
        lastLine(
          sql(`
            select to_char(public.fn_dia_civil_da_organizacao(
              '${org}'::uuid, '2026-12-15T01:30:00+00:00'::timestamptz), 'YYYY-MM-DD');
          `),
        ),
      ).toBe("2026-12-14");
    }
  });

  it("fuso que o `at time zone` aceita e o relatório não reconhece segue a régua do relatório", () => {
    // `organizations.timezone` é texto livre (o onboarding valida só min(1)), e
    // o `at time zone` aceita abreviação ('JST', UTC+9) e deslocamento POSIX que
    // não estão em `pg_timezone_names`. O bloco de vendas de
    // `fn_relatorio_financeiro` só reconhece o que está em `pg_timezone_names`
    // e cai em America/Sao_Paulo no resto. Se o caixa lesse o fuso por outra
    // régua, venda e caixa voltariam a cair em dias diferentes — o defeito da
    // #6240 por outra porta. 16:00 UTC de 15/12: 13:00 de 15/12 em São Paulo,
    // 01:00 de 16/12 em JST.
    // Premissa do caso: 'JST' NÃO é nome de `pg_timezone_names` (só abreviação).
    expect(
      lastLine(sql(`select count(*) from pg_timezone_names where name = 'JST';`)),
    ).toBe("0");
    expect(
      lastLine(
        sql(`
          select to_char(public.fn_dia_civil_da_organizacao(
            '${ORG_ABREVIACAO}'::uuid, '2026-12-15T16:00:00+00:00'::timestamptz), 'YYYY-MM-DD');
        `),
      ),
    ).toBe("2026-12-15");
  });

  it("o relatório de 15/12 em Auckland vê a venda das 19:46 UTC de 14/12 E o caixa dela", () => {
    sql(`
      insert into public.financial_entries
        (id, organization_id, account_id, sale_id, direction, amount_cents, currency,
         description, entry_date, status, paid_at, origin)
      values
        ('6240a888-0000-4000-8000-000000000001', '${ORG_AUCKLAND}', '${CONTA_AUCK}',
         '${VENDA_RELATORIO}', 'in', 14350, 'BRL', 'Comanda #1',
         public.fn_dia_civil_da_organizacao('${ORG_AUCKLAND}'::uuid, '2026-12-14T19:46:00+00:00'::timestamptz),
         'paid', '2026-12-14T19:46:00+00:00', 'sale')
        on conflict (id) do nothing;
    `);

    const dia15 = JSON.parse(
      lastLine(
        sql(`
          set time zone 'UTC';
          ${COMO_MANAGER}
          select public.fn_relatorio_financeiro('${ORG_AUCKLAND}'::uuid, '2026-12-15'::date, '2026-12-15'::date)::text;
        `),
      ),
    ) as {
      comandas_finalizadas: number;
      faturado_cents: number;
      entradas_cents: number;
      saldo_cents: number;
    };

    expect(dia15).toMatchObject({
      comandas_finalizadas: 1,
      faturado_cents: 14350,
      entradas_cents: 14350,
      saldo_cents: 14350,
    });

    const dia14 = JSON.parse(
      lastLine(
        sql(`
          set time zone 'UTC';
          ${COMO_MANAGER}
          select public.fn_relatorio_financeiro('${ORG_AUCKLAND}'::uuid, '2026-12-14'::date, '2026-12-14'::date)::text;
        `),
      ),
    ) as { comandas_finalizadas: number; entradas_cents: number };

    expect(dia14).toMatchObject({ comandas_finalizadas: 0, entradas_cents: 0 });
  });
});

describe("#6240 — o caixa automático no dia civil da organização", () => {
  it("fn_finalizar_comanda grava entry_date no dia da organização, não no da sessão UTC", () => {
    sql(`
      set time zone 'UTC';
      begin;
      ${FUSO_VIZINHO}
      ${COMO_MANAGER}
      select public.fn_finalizar_comanda(
        '${ORG_DINAMICA}'::uuid, '${VENDA_CAIXA}'::uuid, '${FORMA_DIN}'::uuid, 0);
      commit;
    `);

    const datas = datasDoCaixa(idDoLancamentoDaVenda(VENDA_CAIXA, "sale"));
    expect(datas.entrada).toBe(datas.local);
    expect(datas.igualUtc).toBe(false);
  });

  it("fn_estornar_comanda, na mesma transação, cai no mesmo dia da entrada original", () => {
    sql(`
      set time zone 'UTC';
      begin;
      ${FUSO_VIZINHO}
      ${COMO_MANAGER}
      select public.fn_finalizar_comanda(
        '${ORG_DINAMICA}'::uuid, '${VENDA_ESTORNO}'::uuid, '${FORMA_DIN}'::uuid, 0);
      select public.fn_estornar_comanda(
        '${ORG_DINAMICA}'::uuid, '${VENDA_ESTORNO}'::uuid, 'teste #6240');
      commit;
    `);

    const original = datasDoCaixa(idDoLancamentoDaVenda(VENDA_ESTORNO, "sale"));
    const estorno = datasDoCaixa(idDoLancamentoDaVenda(VENDA_ESTORNO, "reversal"));

    expect(estorno.entrada).toBe(original.entrada);
    expect(estorno.local).toBe(original.local);
    expect(estorno.entrada).toBe(estorno.local);
    expect(estorno.igualUtc).toBe(false);
  });

  it("fn_honorarios_parcela_pagar lança o caixa no dia da organização, não no da sessão UTC", () => {
    sql(`
      set time zone 'UTC';
      begin;
      ${FUSO_VIZINHO}
      ${COMO_MANAGER}
      select public.fn_honorarios_parcela_pagar(
        '${ORG_DINAMICA}'::uuid, '${PARCELA_DIN}'::uuid, '${CONTA_DIN}'::uuid);
      commit;
    `);

    const entradaId = lastLine(
      sql(`select financial_entry_id from public.honorarios_parcelas where id = '${PARCELA_DIN}';`),
    );
    const datas = datasDoCaixa(entradaId);
    expect(datas.entrada).toBe(datas.local);
    expect(datas.igualUtc).toBe(false);
  });
});

describe("#6240 — o que fica de fora de propósito", () => {
  it("data escolhida à mão é respeitada e o default da coluna continua current_date", () => {
    const padrao = lastLine(
      sql(`
        select coalesce(column_default, '')
          from information_schema.columns
         where table_schema = 'public'
           and table_name = 'financial_entries'
           and column_name = 'entry_date';
      `),
    );
    expect(padrao.toLowerCase()).toContain("current_date");

    sql(`
      insert into public.financial_entries
        (id, organization_id, account_id, direction, amount_cents, currency,
         description, entry_date, status, origin)
      values
        ('6240a888-0000-4000-8000-000000000002', '${ORG_AUCKLAND}', '${CONTA_AUCK}',
         'out', 777, 'BRL', 'Data escolhida a mao', '2026-12-14', 'pending', 'manual')
        on conflict (id) do nothing;
    `);

    expect(
      lastLine(
        sql(`
          select to_char(entry_date, 'YYYY-MM-DD') from public.financial_entries
           where id = '6240a888-0000-4000-8000-000000000002';
        `),
      ),
    ).toBe("2026-12-14");
  });
});
