import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { listPeopleHandler } from "./people-handler";

describe("lista paginada de pessoas", () => {
  it("ordena e pagina toda a organização e preserva e-mails vinculados", async () => {
    const linhas = Array.from({ length: 47 }, (_, i) => ({
      id: String(i).padStart(3, "0"),
      organization_id: "org-a",
      full_name: `Pessoa ${String(i).padStart(3, "0")}`,
      email: null,
    }));
    linhas.push({ id: "999", organization_id: "org-b", full_name: "Pessoa 999", email: null });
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
            String(a[coluna as "full_name"]).localeCompare(String(b[coluna as "full_name"])),
        );
        return Promise.resolve({
          data: filtradas.slice(inicio, fim + 1),
          count: filtradas.length,
          error: null,
        }).then(resolve);
      },
    };
    const contatos = {
      select: () => contatos,
      eq: () => contatos,
      in: () => contatos,
      not: () => contatos,
      is: () => Promise.resolve({ data: [{ person_id: "026", email: "contato@example.com" }] }),
    };
    const sb = {
      from: (tabela: string) => (tabela === "people" ? query : contatos),
    } as unknown as SupabaseClient;
    const ctx = {
      organization_id: "org-a",
      requestId: "req",
      actor: { type: "user", id: "u", role: "admin" },
    } as HandlerCtx;
    const result = await listPeopleHandler(sb, ctx, {
      limit: 20,
      pagina: { page: 2, order_by: "full_name", order_dir: "desc" },
    });
    expect(result.total).toBe(47);
    expect(result.people).toHaveLength(20);
    expect(result.people[0]).toEqual(expect.objectContaining({ full_name: "Pessoa 026" }));
    expect(result.people[0]?.emails).toEqual(["contato@example.com"]);
  });
});
