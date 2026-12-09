import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type * as RouteHelpers from "@/lib/crm-b2b/route-helpers";

const auth = vi.hoisted(() => ({ supabase: null as unknown }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org-a", supabase: auth.supabase }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/crm-b2b/route-helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof RouteHelpers>()),
  seModuloB2bDesligado: async () => null,
}));
import { GET } from "@/app/api/v1/imports/route";

describe("GET importações paginadas", () => {
  it("aplica organização, ordenação e corte antes de devolver total", async () => {
    const linhas = Array.from({ length: 45 }, (_, i) => ({
      id: String(i).padStart(3, "0"),
      filename: `arquivo-${String(i).padStart(3, "0")}`,
      organization_id: "org-a",
    }));
    linhas.push({ id: "999", filename: "arquivo-999", organization_id: "org-b" });
    auth.supabase = {
      from: () => {
        let org = "";
        let ordem = "";
        let asc = true;
        let inicio = 0;
        let fim = 0;
        const q = {
          select: () => q,
          eq: (_campo: string, valor: string) => {
            org = valor;
            return q;
          },
          order: (campo: string, op: { ascending: boolean }) => {
            if (!ordem) {
              ordem = campo;
              asc = op.ascending;
            }
            return q;
          },
          range: (a: number, b: number) => {
            inicio = a;
            fim = b;
            return q;
          },
          then: (resolve: (v: unknown) => unknown) => {
            const rows = linhas
              .filter((linha) => linha.organization_id === org)
              .sort((a, b) => (asc ? 1 : -1) * a.filename.localeCompare(b.filename));
            return Promise.resolve({
              data: rows.slice(inicio, fim + 1),
              count: rows.length,
              error: null,
            }).then(resolve);
          },
        };
        return q;
      },
    };
    const res = await GET(
      new NextRequest(
        "http://localhost/api/v1/imports?page=2&limit=20&order_by=filename&order_dir=desc",
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta.total).toBe(45);
    expect(body.data).toHaveLength(20);
    expect(body.data[0].filename).toBe("arquivo-024");
  });
});
