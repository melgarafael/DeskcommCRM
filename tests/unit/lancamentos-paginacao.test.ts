import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const db = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org-a", supabase: db.client }),
  tetoDeEscritaDoToken: async () => null,
}));
import { GET } from "@/app/api/v1/financeiro/lancamentos/route";

describe("extrato paginado", () => {
  it("conta e pagina somente registros da organização autorizada", async () => {
    const registros = Array.from({ length: 45 }, (_, i) => ({ id: String(i), organization_id: "org-a" }));
    registros.push({ id: "99", organization_id: "org-b" });
    db.client = { from: () => {
      const filtros: Array<[string, string]> = [];
      let inicio = 0, fim = 0;
      const q = {
        select: () => q,
        eq: (campo: string, valor: string) => { filtros.push([campo, valor]); return q; },
        order: () => q,
        range: (a: number, b: number) => { inicio = a; fim = b; return q; },
        then: (resolve: (v: unknown) => unknown) => {
          const filtrados = registros.filter((l) => filtros.every(([k, v]) => l[k as keyof typeof l] === v));
          return Promise.resolve({ data: filtrados.slice(inicio, fim + 1), count: filtrados.length, error: null }).then(resolve);
        },
      };
      return q;
    } };
    const response = await GET(new NextRequest("http://localhost/api/v1/financeiro/lancamentos?page=2&limit=20"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.meta.total).toBe(45);
    expect(body.data).toHaveLength(20);
    expect(body.data[0].id).toBe("20");
  });
  it("recusa uma página inválida antes de consultar o banco", async () => {
    const response = await GET(new NextRequest("http://localhost/api/v1/financeiro/lancamentos?page=0"));
    expect(response.status).toBe(422);
  });
});
