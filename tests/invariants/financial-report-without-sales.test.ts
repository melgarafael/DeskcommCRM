import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const org = "db31aa5c-0fe7-4268-a78a-32fe21919013";
const account = "15bc7667-5782-4a83-ac38-4ee93cfe30c2";

function report(from: string, to: string) {
  return JSON.parse(
    lastLine(sql(`select public.fn_relatorio_financeiro('${org}', '${from}', '${to}')::text;`)),
  );
}

const noSales = {
  comandas_finalizadas: 0,
  comandas_estornadas: 0,
  faturado_cents: 0,
  ticket_medio_cents: 0,
  por_forma: [],
  por_profissional: [],
  por_servico: [],
  por_cliente: [],
};

beforeAll(() => {
  expect(sql("select to_regclass('public.sales') is null;")).toBe("t");
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${org}', 'report-cash-only', 'Cash report', 'Cash report');
    insert into public.financial_accounts (id, organization_id, name)
      values ('${account}', '${org}', 'Cash');
    insert into public.financial_entries
      (organization_id, account_id, direction, amount_cents, currency, entry_date, status, paid_at, origin)
    values
      ('${org}', '${account}', 'in',  10000, 'BRL', '2026-11-01', 'paid', now(), 'manual'),
      ('${org}', '${account}', 'in',  20000, 'EUR', '2026-11-02', 'paid', now(), 'manual'),
      ('${org}', '${account}', 'out',  5000, 'BRL', '2026-11-03', 'paid', now(), 'manual'),
      ('${org}', '${account}', 'out',   100, 'EUR', '2026-11-04', 'pending', null, 'manual'),
      ('${org}', '${account}', 'in',    100, 'USD', '2026-12-01', 'paid', now(), 'manual');
  `);
});

describe("financial report without the optional sales tables", () => {
  it("returns a complete block per currency while preserving the legacy totals", () => {
    const result = report("2026-11-01", "2026-11-30");
    expect(result).toEqual({
      de: "2026-11-01",
      ate: "2026-11-30",
      ...noSales,
      entradas_cents: 30000,
      saidas_cents: 5000,
      saldo_cents: 25000,
      por_moeda: {
        BRL: { ...noSales, entradas_cents: 10000, saidas_cents: 5000, saldo_cents: 5000 },
        EUR: { ...noSales, entradas_cents: 20000, saidas_cents: 0, saldo_cents: 20000 },
      },
    });
  });

  it("keeps an empty period empty", () => {
    expect(report("2026-10-01", "2026-10-31")).toEqual({
      de: "2026-10-01",
      ate: "2026-10-31",
      ...noSales,
      entradas_cents: 0,
      saidas_cents: 0,
      saldo_cents: 0,
      por_moeda: {},
    });
  });
});
