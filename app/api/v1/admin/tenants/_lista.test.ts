/**
 * #6521 — o filtro `q` da listagem de tenants usava `slug::text.ilike` dentro
 * de `query.or(...)`. A gramática de `or` do PostgREST não aceita casts
 * (PGRST100: "unexpected text ('::')"), então QUALQUER busca com `q` derrubava
 * a rota com 500 — tanto na listagem quanto no export, que leem daqui.
 *
 * `slug` é citext, e ILIKE funciona direto nele; o cast era sintaxe inválida. O teste
 * prende a string exata do filtro (sem cast) e o filtro de cursor vizinho,
 * que usa `and(...)` aninhado e segue válido.
 */
import { describe, expect, it } from "vitest";

import { listarTenants } from "./_lista";

interface Chamada {
  or: string[];
  eq: Array<[string, string]>;
  is: string[];
}

function stubAdmin() {
  const chamadas: Chamada = { or: [], eq: [], is: [] };
  const builder: Record<string, unknown> = {
    from(table: string) {
      expect(table).toBe("organizations");
      return builder;
    },
    select() {
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
    eq(column: string, value: string) {
      chamadas.eq.push([column, value]);
      return builder;
    },
    is(column: string) {
      chamadas.is.push(column);
      return builder;
    },
    or(filter: string) {
      chamadas.or.push(filter);
      return builder;
    },
    then(onOk: (r: { data: unknown[]; error: null }) => unknown, onErr: (e: unknown) => unknown) {
      return Promise.resolve({ data: [], error: null }).then(onOk, onErr);
    },
  };
  return { admin: builder as never, chamadas };
}

describe("listarTenants — filtro q sem cast (::text) que o PostgREST rejeita (#6521)", () => {
  it("o filtro q é ilike em três colunas, sem cast no slug", async () => {
    const { admin, chamadas } = stubAdmin();
    await listarTenants(admin, { q: "acme", limit: 30 });
    expect(chamadas.or).toEqual([
      "display_name.ilike.%acme%,slug.ilike.%acme%,cnpj.ilike.%acme%",
    ]);
  });

  it("status e cursor não mudam: eq/is para onboarding e o or do cursor seguem intactos", async () => {
    const { admin, chamadas } = stubAdmin();
    await listarTenants(admin, {
      status: "onboarding",
      cursor: Buffer.from(
        JSON.stringify({ created_at: "2026-01-01T00:00:00Z", id: "org-1" }),
      ).toString("base64url"),
      limit: 30,
    });
    expect(chamadas.eq).toEqual([["status", "active"]]);
    expect(chamadas.is).toEqual(["onboarded_at"]);
    expect(chamadas.or).toContain(
      "created_at.lt.2026-01-01T00:00:00Z,and(created_at.eq.2026-01-01T00:00:00Z,id.lt.org-1)",
    );
  });
});
