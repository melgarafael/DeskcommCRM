import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveAuthDual } from "@/lib/api/auth-dual";
import { GET } from "./route";

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

const organizationId = "11111111-1111-4111-8111-111111111111";

function setup(timezone: string | null, instant = "2026-12-01T01:30:00Z") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(instant));
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: { timezone }, error: null }),
  };
  const db = {
    from: vi.fn(() => query),
    rpc: vi.fn(async (_name: string, args: { p_de: string; p_ate: string }) => ({
      data: { de: args.p_de, ate: args.p_ate },
      error: null,
    })),
  };
  vi.mocked(resolveAuthDual).mockResolvedValue({ ok: true, organizationId, supabase: db } as never);
  return { db, query };
}

const report = (params = "") =>
  GET(new NextRequest(`http://localhost/api/v1/reports/financeiro${params}`));

describe("financial report calendar dates", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["America/Sao_Paulo", "2026-12-01T01:30:00Z", "2026-11-01", "2026-11-30"],
    ["Asia/Tokyo", "2026-11-30T16:30:00Z", "2026-12-01", "2026-12-01"],
    ["Invalid/Zone", "2026-12-01T01:30:00Z", "2026-11-01", "2026-11-30"],
  ])("defaults to the organization's month in %s", async (zone, instant, de, ate) => {
    const { db, query } = setup(zone, instant);
    expect((await report()).status).toBe(200);
    expect(db.rpc).toHaveBeenCalledWith("fn_relatorio_financeiro", {
      p_org: organizationId,
      p_de: de,
      p_ate: ate,
    });
    expect(db.from).toHaveBeenCalledWith("organizations");
    expect(query.eq).toHaveBeenCalledWith("id", organizationId);
  });

  it.each([
    ["?ate=2026-11-29", "2026-11-01", "2026-11-29"],
    ["?de=2026-11-12", "2026-11-12", "2026-11-30"],
  ])("fills only the missing date for %s", async (params, de, ate) => {
    setup("America/Sao_Paulo");
    expect(await (await report(params)).json()).toMatchObject({ data: { de, ate } });
  });

  it("passes explicit dates unchanged without a timezone query", async () => {
    const { db } = setup(null);
    const res = await report("?de=2024-02-01&ate=2024-02-29");
    expect(await res.json()).toMatchObject({ data: { de: "2024-02-01", ate: "2024-02-29" } });
    expect(db.from).not.toHaveBeenCalled();
  });

  it("rejects an impossible date before computing the default or calling the report", async () => {
    const { db } = setup("Asia/Tokyo");
    expect((await report("?de=2026-02-01&ate=2026-02-29")).status).toBe(422);
    expect(db.from).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("does not report the wrong month if the timezone lookup fails", async () => {
    const { db, query } = setup(null);
    query.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "Unavailable" } });
    expect((await report()).status).toBe(500);
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
