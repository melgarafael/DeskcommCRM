import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ requireRole: vi.fn(), contasCompartilhadas: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDividaEstrita: async () => false }));
vi.mock("@/lib/auth/conta-compartilhada", () => ({ contasCompartilhadas: h.contasCompartilhadas }));
vi.mock("@/lib/auth/conta-trancada", () => ({
  contasTrancadas: async (emails: string[]) => new Set(emails.filter((e) => !e.startsWith("livre"))),
}));
vi.mock("@/lib/audit", () => ({ isServiceRoleConfigured: () => true, hashEmail: (e: string) => e }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@a.test` } }, error: null }) } },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const c = {
      select: () => c,
      eq: () => c,
      order: () => c,
      range: async (inicio: number) => ({
        data: inicio === 0 ? ["adm", "so-aqui", "compartilhada", "livre"].map((user_id) => ({ user_id })) : [],
        error: null,
      }),
    };
    return { from: () => c };
  },
}));

import { GET } from "./route";

const podeDestrancar = async () => {
  const { data } = await (await GET(new NextRequest("http://localhost/x"))).json();
  return data.filter((m: { login_unlockable: boolean }) => m.login_unlockable).map((m: { user_id: string }) => m.user_id);
};

beforeEach(() => {
  vi.clearAllMocks();
  h.requireRole.mockResolvedValue({ ok: true, user: { id: "adm", idioma: "pt-BR" }, org: { orgId: "org-a" } });
  h.contasCompartilhadas.mockResolvedValue(new Set(["compartilhada"]));
});

describe("quem a lista da equipe deixa destrancar", () => {
  it("a própria pessoa e quem só tem acesso aqui, e só se estiver trancado", async () => {
    expect(await podeDestrancar()).toEqual(["adm", "so-aqui"]);
    expect(h.contasCompartilhadas).toHaveBeenCalledWith(expect.anything(), "org-a", ["so-aqui", "compartilhada"]);
  });

  it("consulta que falha só deixa a própria pessoa", async () => {
    h.contasCompartilhadas.mockRejectedValue(new Error("fora do ar"));
    expect(await podeDestrancar()).toEqual(["adm"]);
  });

  it("o administrador da instalação destranca todos", async () => {
    h.requireRole.mockResolvedValue({
      ok: true,
      user: { id: "adm", idioma: "pt-BR", is_platform_admin: true, platform_admin_scope: "full" },
      org: { orgId: "org-a" },
    });
    expect(await podeDestrancar()).toEqual(["adm", "so-aqui", "compartilhada"]);
  });
});
