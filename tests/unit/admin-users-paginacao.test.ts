import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ requireAdmin: vi.fn(), createAdmin: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: mocks.requireAdmin,
  falhaDaEscritaDePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdmin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
import { GET } from "@/app/api/v1/admin/users/route";

describe("GET admin/users modo página", () => {
  it("conta e ordena todos os vínculos, inclusive após o limite do PostgREST", async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => ({
      user_id: `id-${i}`,
      organization_id: "org",
      role: "agent",
      accepted_at: null,
      revoked_at: null,
      organizations: { display_name: "Empresa", slug: "empresa" },
    }));
    const users = rows.map((r, i) => ({
      id: r.user_id,
      email: `pessoa-${String(1000 - i).padStart(4, "0")}@example.test`,
      user_metadata: {},
      created_at: "2026-01-01T00:00:00Z",
    }));
    const range = vi.fn(async (a: number, b: number) => ({
      data: rows.slice(a, Math.min(b + 1, a + 300)),
      error: null,
    }));
    const query = { order: vi.fn(), eq: vi.fn(), range };
    query.order.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.requireAdmin.mockResolvedValue({ user: { id: "admin" } });
    mocks.createAdmin.mockReturnValue({
      from: () => ({ select: () => query }),
      auth: {
        admin: {
          listUsers: async ({ page, perPage }: { page: number; perPage: number }) => ({
            data: { users: users.slice((page - 1) * perPage, page * perPage) },
            error: null,
          }),
        },
      },
    });
    mocks.audit.mockResolvedValue(undefined);
    const res = await GET(
      new NextRequest(
        "http://localhost/api/v1/admin/users?page=51&limit=20&order_by=email&order_dir=asc",
      ),
    );
    const body = (await res.json()) as {
      data: Array<{ email: string }>;
      meta: { total: number; total_pages: number; page: number };
    };
    expect(res.status).toBe(200);
    expect(body.meta).toMatchObject({ total: 1001, total_pages: 51, page: 51 });
    expect(body.data).toHaveLength(1);
    expect(body.data[0]?.email).toBe("pessoa-1000@example.test");
    expect(range).toHaveBeenCalledTimes(5);
  });
});
