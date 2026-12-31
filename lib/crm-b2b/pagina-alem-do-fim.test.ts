import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { listCompaniesHandler } from "./companies-handler";
import { listPeopleHandler } from "./people-handler";

const ctx = {
  organization_id: "org-a",
  requestId: "req",
  actor: { type: "user", id: "u", role: "admin" },
} as HandlerCtx;

describe.each([
  { nome: "empresas", handler: listCompaniesHandler, campo: "companies" },
  { nome: "pessoas", handler: listPeopleHandler, campo: "people" },
])("página além do fim: $nome", ({ handler, campo }) => {
  it("reconta apenas a organização e a busca pedida", async () => {
    const filtros: Array<Array<[string, string]>> = [];
    const sb = {
      from: () => {
        const atual: Array<[string, string]> = [];
        filtros.push(atual);
        const q = {
          select: () => q,
          order: () => q,
          range: () => q,
          eq: (k: string, v: string) => {
            atual.push([k, v]);
            return q;
          },
          or: (v: string) => {
            atual.push(["busca", v]);
            return q;
          },
          then: (resolve: (v: unknown) => unknown) =>
            Promise.resolve(
              filtros.length === 1
                ? { data: null, count: null, error: { code: "PGRST103", message: "range" } }
                : { data: null, count: 21, error: null },
            ).then(resolve),
        };
        return q;
      },
    } as unknown as SupabaseClient;
    const resultado = await handler(sb, ctx, {
      search: "ana",
      limit: 10,
      pagina: { page: 4, order_by: "id", order_dir: "asc" },
    });
    expect(resultado).toMatchObject({ [campo]: [], total: 21 });
    expect(filtros).toHaveLength(2);
    expect(filtros[1]).toEqual(filtros[0]);
    expect(filtros[1]).toContainEqual(["organization_id", "org-a"]);
  });
});
