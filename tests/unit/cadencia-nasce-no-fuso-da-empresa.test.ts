import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { POST } from "@/app/api/v1/cadencias/route";
import { configuracaoPadrao } from "@/lib/cadencias/exemplos";

/** A janela de envio é lida no fuso da cadência: nascer em São Paulo manda e-mail de madrugada em Kyiv. */

let timezone: string | null = null;
const gravadas: Array<{ configuracao: { fuso: string } }> = [];

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u1", idioma: "uk" }, org: { orgId: "org-1" } }),
}));
vi.mock("@/lib/cadencias/modulo", () => ({ cadenciasLigadas: async () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        insert: (linha: (typeof gravadas)[number]) => {
          gravadas.push(linha);
          return q;
        },
        maybeSingle: async () => ({
          data: tabela === "organizations" ? { timezone } : null,
          error: null,
        }),
        single: async () => ({ data: { id: "c1" }, error: null }),
      };
      return q;
    },
  }),
}));

const criar = () =>
  POST(
    new NextRequest("http://localhost/api/v1/cadencias", {
      method: "POST",
      body: JSON.stringify({ name: "Teste" }),
    }),
  );

beforeEach(() => {
  gravadas.length = 0;
});

it("a cadência nova nasce no fuso da empresa", async () => {
  timezone = "Europe/Kyiv";
  expect((await criar()).status).toBe(201);
  expect(gravadas[0]!.configuracao.fuso).toBe("Europe/Kyiv");
});

it("sem fuso utilizável na empresa, fica o padrão", async () => {
  for (const ruim of [null, "Marte/Base"]) {
    timezone = ruim;
    await criar();
  }
  expect(gravadas.map((g) => g.configuracao.fuso)).toEqual(
    Array(2).fill(configuracaoPadrao().fuso),
  );
});
