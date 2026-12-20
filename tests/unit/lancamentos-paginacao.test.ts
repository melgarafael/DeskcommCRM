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
    const registros = Array.from({ length: 45 }, (_, i) => ({
      id: String(i),
      organization_id: "org-a",
    }));
    registros.push({ id: "99", organization_id: "org-b" });
    db.client = {
      from: () => {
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
          then: (resolve: (v: unknown) => unknown) => {
            const filtrados = registros.filter((l) =>
              filtros.every(([k, v]) => l[k as keyof typeof l] === v),
            );
            return Promise.resolve({
              data: filtrados.slice(inicio, fim + 1),
              count: filtrados.length,
              error: null,
            }).then(resolve);
          },
        };
        return q;
      },
    };
    const response = await GET(
      new NextRequest("http://localhost/api/v1/financeiro/lancamentos?page=2&limit=20"),
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.meta.total).toBe(45);
    expect(body.data).toHaveLength(20);
    expect(body.data[0].id).toBe("20");
  });
  it("reconta com os mesmos filtros quando a página não existe mais", async () => {
    const consultas: Array<string[]> = [];
    db.client = {
      from: () => {
        const filtros: string[] = [];
        consultas.push(filtros);
        const q = {
          select: () => q,
          order: () => q,
          range: () => q,
          eq: (k: string, v: string) => {
            filtros.push(`${k}:${v}`);
            return q;
          },
          gte: (k: string, v: string) => {
            filtros.push(`${k}>=${v}`);
            return q;
          },
          lte: (k: string, v: string) => {
            filtros.push(`${k}<=${v}`);
            return q;
          },
          then: (resolve: (v: unknown) => unknown) =>
            Promise.resolve(
              consultas.length === 1
                ? { data: null, count: null, error: { code: "PGRST103", message: "range" } }
                : { data: null, count: 21, error: null },
            ).then(resolve),
        };
        return q;
      },
    };
    const res = await GET(
      new NextRequest(
        "http://localhost/api/v1/financeiro/lancamentos?page=4&limit=10&status=paid&de=2026-01-01",
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      data: [],
      meta: { total: 21, page: 4, page_size: 10 },
    });
    expect(consultas[1]).toEqual(consultas[0]);
    expect(consultas[1]).toContain("organization_id:org-a");
  });
  it("recusa uma página inválida antes de consultar o banco", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/v1/financeiro/lancamentos?page=0"),
    );
    expect(response.status).toBe(422);
  });
});
