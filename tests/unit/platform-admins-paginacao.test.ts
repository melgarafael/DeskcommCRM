import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ requireAdmin: vi.fn(), createAdmin: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: mocks.requireAdmin,
  falhaDaEscritaDePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdmin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

import { GET } from "@/app/api/v1/admin/platform-admins/route";

describe("lista de administradores da plataforma", () => {
  it("lê todas as fatias e mantém o total quando há mais de mil registros", async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => ({
      user_id: `id-${i}`,
      granted_by: null,
      granted_at: "2026-01-01T00:00:00Z",
      scope: null,
      mfa_required: false,
      reason: null,
      revoked_at: null,
      revoked_by: null,
      revoke_reason: null,
    }));
    const range = vi.fn(async (a: number, b: number) => ({
      data: rows.slice(a, Math.min(b + 1, a + 300)),
      error: null,
    }));
    const query = { order: vi.fn(), range };
    query.order.mockReturnValue(query);
    mocks.requireAdmin.mockResolvedValue({ user: { id: "admin" } });
    mocks.createAdmin.mockReturnValue({
      from: () => ({ select: () => query }),
      auth: {
        admin: { getUserById: async (id: string) => ({ data: { user: { id } }, error: null }) },
      },
    });
    mocks.audit.mockResolvedValue(undefined);
    const response = await GET(new NextRequest("http://localhost/api/v1/admin/platform-admins"));
    const body = (await response.json()) as { data: Array<{ user_id: string }> };
    expect(response.status).toBe(200);
    expect(body.data).toHaveLength(1001);
    expect(body.data[1000]?.user_id).toBe("id-1000");
    expect(range).toHaveBeenCalledTimes(5);
  });
});
