import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { pool, query, pending } = vi.hoisted(() => {
  const query = vi.fn();
  const pending = vi.fn().mockResolvedValue({ rows: [] });
  const pool = vi.fn(() => ({
    query: (sql: string) => (sql.includes("public.conversations") ? pending(sql) : query(sql)),
  }));
  return { pool, query, pending };
});

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({ requirePlatformAdmin: async () => ({}) }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: pool }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      // The old dashboard reads this lifetime total even after the month changes.
      const data =
        table === "ai_budgets"
          ? [{ ...budget("a", "bloquear", "100"), current_month_consumed_cents: 900 }]
          : [];
      const step = () => builder;
      const builder = {
        data,
        count: table === "organizations" ? 4 : 0,
        error: null,
        select: step,
        eq: step,
        gt: step,
        lt: step,
        lte: step,
        not: step,
        or: step,
        order: step,
        limit: step,
      };
      return builder;
    },
  }),
}));

function budget(organization_id: string, enforcement_mode: string, spent_cents: string) {
  return {
    organization_id,
    display_name: organization_id,
    monthly_limit_cents: 1000,
    enforcement_mode,
    spent_cents,
  };
}

async function dashboard() {
  const response = await GET(new NextRequest("http://localhost/api/v1/admin/dashboard/kpis"));
  expect(response.status).toBe(200);
  return (await response.json()).data;
}

describe("platform dashboard pending queues", () => {
  it("counts each entire queue before limiting alerts, independently of the ten-minute KPI", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    pending.mockClear().mockResolvedValueOnce({
      rows: [
        { organization_id: "a", display_name: "Store", pending_count: "2051" },
        { organization_id: "b", display_name: null, pending_count: "51" },
      ],
    });

    const data = await dashboard();
    expect(data.conv_pending_10min).toBe(0);
    expect(data.alerts).toMatchObject([
      {
        kind: "tenant_pending_overflow",
        tenant_id: "a",
        tenant_name: "Store",
        message: "2051 conversas pendentes sem atendimento",
        link: "/admin/tenants/a/health",
      },
      { tenant_id: "b", tenant_name: "b", message: "51 conversas pendentes sem atendimento" },
    ]);
    expect(pending).toHaveBeenCalledTimes(1);
  });

  it("keeps the other alerts when the queue count is unavailable", async () => {
    query.mockResolvedValueOnce({ rows: [budget("a", "avisar", "810")] });
    pending.mockRejectedValueOnce(new Error("pending count unavailable"));
    const data = await dashboard();
    expect(data.ai_budget_warnings).toBe(1);
    expect(data.alerts).toMatchObject([{ kind: "ai_budget", tenant_id: "a" }]);
  });
});

describe("platform dashboard AI budgets", () => {
  it("ignores 90% lifetime spend when only 10% was spent this month (#5021)", async () => {
    query.mockResolvedValueOnce({ rows: [budget("a", "bloquear", "100")] });
    const data = await dashboard();
    expect(data.ai_budget_warnings).toBe(0);
    expect(data.alerts).toEqual([]);
  });

  it("counts from 80% inclusive and ranks only actionable alerts in a single database read", async () => {
    query
      .mockClear()
      .mockResolvedValueOnce({
        rows: [
          budget("a", "avisar", "800"),
          budget("b", "bloquear", "799.9999"),
          budget("c", "off", "1100"),
          budget("d", "bloquear", "1000"),
        ],
      });
    // Cross a millisecond boundary between alerts to exercise the final time sort.
    vi.useFakeTimers({ toFake: ["Date"] });
    const original = Date.prototype.toISOString;
    const iso = vi.spyOn(Date.prototype, "toISOString").mockImplementation(function (this: Date) {
      vi.setSystemTime(Date.now() + 1);
      return original.call(this);
    });
    const data = await dashboard().finally(() => {
      iso.mockRestore();
      vi.useRealTimers();
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toMatch(/fn_gasto_de_ia_do_mes\(b\.organization_id\)/);
    expect(data.ai_budget_warnings).toBe(3);
    expect(data.alerts).toMatchObject([
      {
        tenant_id: "d",
        severity: "warning",
        message: expect.stringContaining("100% do teto mensal"),
        link: "/admin/tenants/d/health",
      },
      {
        tenant_id: "a",
        severity: "warning",
        message: expect.stringContaining("80% do teto mensal"),
      },
    ]);
  });

  it("keeps unrelated KPIs and distinguishes an unavailable reading from zero", async () => {
    pool.mockImplementationOnce(() => {
      throw new Error("pool unavailable");
    });
    query.mockRejectedValueOnce(new Error("query failed"));
    for (let i = 0; i < 2; i++) {
      expect(await dashboard()).toMatchObject({
        tenants_active: 4,
        ai_budget_warnings: null,
        alerts: [],
      });
    }
  });
});
