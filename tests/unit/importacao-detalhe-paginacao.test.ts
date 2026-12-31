import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type * as RouteHelpers from "@/lib/crm-b2b/route-helpers";

const auth = vi.hoisted(() => ({ supabase: null as unknown }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org-a", supabase: auth.supabase }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/crm-b2b/route-helpers", async (original) => ({
  ...(await original<typeof RouteHelpers>()),
  seModuloB2bDesligado: async () => null,
}));
import { GET } from "@/app/api/v1/imports/[id]/route";

describe("linhas de importação paginadas", () => {
  it("filtra a organização e a importação antes de contar e cortar", async () => {
    const linhas = Array.from({ length: 45 }, (_, i) => ({
      id: String(i),
      row_number: i + 1,
      status: "ok",
      organization_id: "org-a",
      batch_id: "batch-a",
    }));
    linhas.push({
      id: "99",
      row_number: 99,
      status: "ok",
      organization_id: "org-b",
      batch_id: "batch-a",
    });
    auth.supabase = {
      from: (table: string) => {
        const filtros: Array<[string, string]> = [];
        let inicio = 0,
          fim = 0;
        const q = {
          select: () => q,
          eq: (campo: string, valor: string) => {
            filtros.push([campo, valor]);
            return q;
          },
          order: () => q,
          range: (a: number, b: number) => {
            inicio = a;
            fim = b;
            return q;
          },
          maybeSingle: async () => ({ data: { id: "batch-a" }, error: null }),
          then: (resolve: (v: unknown) => unknown) => {
            const filtradas = linhas.filter((l) =>
              filtros.every(([k, v]) => l[k as keyof typeof l] === v),
            );
            return Promise.resolve({
              data: filtradas.slice(inicio, fim + 1),
              count: filtradas.length,
              error: null,
            }).then(resolve);
          },
        };
        if (table !== "import_batches" && table !== "import_rows")
          throw new Error("unexpected table");
        return q;
      },
    };
    const res = await GET(
      new NextRequest("http://localhost/api/v1/imports/batch-a?page=2&limit=20"),
      { params: Promise.resolve({ id: "batch-a" }) },
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.meta.total).toBe(45);
    expect(body.data.rows).toHaveLength(20);
    expect(body.data.rows[0].row_number).toBe(21);
  });
});
