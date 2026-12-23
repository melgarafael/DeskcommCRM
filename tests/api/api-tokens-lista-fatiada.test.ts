import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org-a" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const query = {
        select: () => query,
        eq: (field: string, value: string) => {
          expect([field, value]).toEqual(["organization_id", "org-a"]);
          return query;
        },
        order: () => query,
        range: async (inicio: number, fim: number) => ({
          data: Array.from({ length: 1001 }, (_, i) => ({ id: `id-${i}` })).slice(inicio, fim + 1),
          error: null,
        }),
      };
      return query;
    },
  }),
}));

import { GET } from "@/app/api/v1/settings/api-tokens/route";

describe("GET de tokens", () => {
  it("inclui registros além da primeira fatia de mil", async () => {
    const response = await GET(new NextRequest("http://localhost/api/v1/settings/api-tokens"));
    const body = await response.json();
    expect(body.data).toHaveLength(1001);
    expect(body.data[1000]).toEqual({ id: "id-1000" });
  });
});
