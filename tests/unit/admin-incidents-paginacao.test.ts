import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ requireAdmin: vi.fn(), createAdmin: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: mocks.requireAdmin,
  falhaDaEscritaDePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdmin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
import { GET } from "@/app/api/v1/admin/incidents/route";

describe("GET admin/incidents modo página", () => {
  it("conta os incidentes filtrados e retorna a última página ao pedir uma página além do fim", async () => {
    const rows = Array.from({ length: 41 }, (_, i) => ({
      id: `id-${i}`,
      created_at: `2026-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`,
      type: "erro",
      severity: "warning",
      status: "open",
      organizations: null,
    }));
    const ranges: Array<[number, number]> = [];
    let head = false;
    const query = {
      select: (_columns: string, options?: { head?: boolean }) => {
        head = options?.head ?? false;
        return query;
      },
      eq: () => query,
      order: () => query,
      range: (a: number, b: number) => {
        ranges.push([a, b]);
        return query;
      },
      then: (resolve: (v: unknown) => unknown) => {
        const [a, b] = ranges[ranges.length - 1] ?? [0, 0];
        return Promise.resolve({
          data: head ? null : rows.slice(a, b + 1),
          error: null,
          count: rows.length,
        }).then(resolve);
      },
    };
    mocks.requireAdmin.mockResolvedValue({ user: { id: "admin" } });
    mocks.createAdmin.mockReturnValue({ from: () => query });
    mocks.audit.mockResolvedValue(undefined);
    const res = await GET(
      new NextRequest(
        "http://localhost/api/v1/admin/incidents?page=99&limit=20&order_by=type&order_dir=asc",
      ),
    );
    const body = (await res.json()) as {
      data: Array<{ id: string }>;
      meta: { total: number; total_pages: number; page: number };
    };
    expect(res.status).toBe(200);
    expect(body.meta).toMatchObject({ total: 41, total_pages: 3, page: 3 });
    expect(body.data.map((r) => r.id)).toEqual(["id-40"]);
    expect(ranges).toEqual([[40, 59]]);
  });
});
