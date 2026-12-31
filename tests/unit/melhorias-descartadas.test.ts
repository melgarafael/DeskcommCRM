import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

/** Nem a lista da tela do agente nem a do MCP mostram a melhoria que alguém já descartou na fila dos trabalhadores. */
const filtros = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org", idioma: "pt-BR" }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const cadeia: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit", "not"]) cadeia[m] = () => cadeia;
      cadeia.is = (...args: unknown[]) => (filtros.push(args), cadeia);
      cadeia.maybeSingle = async () => ({ data: { id: "a" } });
      cadeia.then = (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
      return cadeia;
    },
  }),
}));

import { crmListImprovementProposals } from "@/lib/mcp/tools/evolucao";
import { createAdminClient } from "@/lib/supabase/admin";
import { GET } from "@/app/api/v1/ai/agents/[id]/proposals/route";

it.each(["pending", "all"])("status=%s", async (status) => {
  filtros.length = 0;
  const r = await GET(new NextRequest(`http://local/api?status=${status}`), { params: Promise.resolve({ id: "7a000000-0000-4000-8000-000000000001" }) });
  expect(r.status).toBe(200);
  expect(filtros).toContainEqual(["evidence->>descartada_em", null]);
});

it("pelo MCP", async () => {
  filtros.length = 0;
  const ctx = { supabase: createAdminClient(), organizationId: "org" } as unknown as Parameters<typeof crmListImprovementProposals.handler>[1];
  expect(await crmListImprovementProposals.handler({ limite: 20 } as never, ctx)).toEqual({ propostas: [] });
  expect(filtros).toContainEqual(["evidence->>descartada_em", null]);
});
