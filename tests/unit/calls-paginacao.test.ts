import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const db = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org-a", supabase: db.client }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/app/api/v1/conversations/_handler", () => ({ idsDeContatosPessoais: async () => [] }));
vi.mock("@/lib/voip/ariClient", () => ({ originateCall: vi.fn() }));
import { GET } from "@/app/api/v1/calls/route";

describe("histórico de chamadas paginado", () => {
  it("conta e pagina apenas as chamadas da organização autorizada", async () => {
    const registros = Array.from({ length: 45 }, (_, i) => ({ id: String(i), organization_id: "org-a", provider: "sip", status: "ended", end_reason: null }));
    registros.push({ id: "99", organization_id: "org-b", provider: "sip", status: "ended", end_reason: null });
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
    const response = await GET(new NextRequest("http://localhost/api/v1/calls?page=2&limit=20"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.meta.total).toBe(45);
    expect(body.data).toHaveLength(20);
    expect(body.data[0].id).toBe("20");
  });
  it("não afirma um total paginado para status calculado depois da consulta", async () => {
    const response = await GET(new NextRequest("http://localhost/api/v1/calls?page=1&status=completed"));
    expect(response.status).toBe(422);
  });
});
