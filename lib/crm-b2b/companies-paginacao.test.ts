import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { listCompaniesHandler } from "./companies-handler";

describe("lista paginada de empresas", () => {
  it("ordena e pagina a organização inteira sem incluir outra organização", async () => {
    const linhas = Array.from({ length: 47 }, (_, i) => ({
      id: String(i).padStart(3, "0"),
      organization_id: "org-a",
      legal_name: `Empresa ${String(i).padStart(3, "0")}`,
    }));
    linhas.push({ id: "999", organization_id: "org-b", legal_name: "Empresa 999" });
    let org = "";
    let coluna = "";
    let asc = true;
    let inicio = 0;
    let fim = 0;
    const query = {
      select: () => query,
      eq: (_campo: string, valor: string) => {
        org = valor;
        return query;
      },
      order: (campo: string, opts: { ascending: boolean }) => {
        if (!coluna) {
          coluna = campo;
          asc = opts.ascending;
        }
        return query;
      },
      range: (de: number, ate: number) => {
        inicio = de;
        fim = ate;
        return query;
      },
      then: (resolve: (x: unknown) => unknown) => {
        const filtradas = linhas.filter((linha) => linha.organization_id === org);
        filtradas.sort(
          (a, b) =>
            (asc ? 1 : -1) *
            String(a[coluna as "legal_name"]).localeCompare(String(b[coluna as "legal_name"])),
        );
        return Promise.resolve({
          data: filtradas.slice(inicio, fim + 1),
          count: filtradas.length,
          error: null,
        }).then(resolve);
      },
    };
    const sb = { from: () => query } as unknown as SupabaseClient;
    const ctx = {
      organization_id: "org-a",
      requestId: "req",
      actor: { type: "user", id: "u", role: "admin" },
    } as HandlerCtx;
    const result = await listCompaniesHandler(sb, ctx, {
      limit: 20,
      pagina: { page: 2, order_by: "legal_name", order_dir: "desc" },
    });
    expect(result.total).toBe(47);
    expect(result.has_more).toBe(true);
    expect(result.companies).toHaveLength(20);
    expect(result.companies[0]?.legal_name).toBe("Empresa 026");
  });
});
