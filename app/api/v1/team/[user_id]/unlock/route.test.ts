import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { tabelasEmMemoria } from "@/tests/helpers/tabelas-em-memoria";

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  audit: vi.fn(async () => undefined),
  destrancar: vi.fn(async () => "destrancado" as string),
  suporte: vi.fn(async (): Promise<Response | null> => null),
  filtros: [] as [string, unknown][],
  vinculos: [] as { id: string; organization_id: string; user_id: string; revoked_at: string | null }[],
  daInstalacao: [] as { user_id: string; revoked_at: string | null }[],
  tabelaForaDoAr: null as string | null,
  devendoCodigo: false,
  emails: {} as Record<string, string>,
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/auth/destrancar-login", () => ({ destrancarLogin: h.destrancar }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.suporte }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDividaEstrita: async () => h.devendoCodigo }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const consulta = tabelasEmMemoria({ user_organizations: h.vinculos, platform_admins: h.daInstalacao }).cliente.from(tabela);
      if (tabela !== h.tabelaForaDoAr) return consulta;
      const caida = { in: () => caida, neq: () => caida, is: async () => ({ data: null, error: { message: "fora do ar" } }) };
      return { select: () => caida };
    },
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: h.emails[id] } }, error: null }) } },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const filtros: Record<string, unknown> = {};
      const c = {
        select: () => c,
        eq: (k: string, v: unknown) => ((filtros[k] = v), c),
        maybeSingle: async () => ({
          data: h.vinculos.find((l) => l.organization_id === filtros.organization_id && l.user_id === filtros.user_id) ?? null,
          error: null,
        }),
      };
      return c;
    },
  }),
}));

import { POST } from "./route";

const [ORG_A, ORG_B, ADMIN, PESSOA] = ["org-a", "org-b", "admin-a", "pessoa"];
const destrancar = (id: string) =>
  POST(new NextRequest("http://localhost/x", { method: "POST" }), { params: Promise.resolve({ user_id: id }) });

beforeEach(() => {
  vi.clearAllMocks();
  h.requireRole.mockResolvedValue({ ok: true, user: { id: ADMIN, idioma: "pt-BR" }, org: { orgId: ORG_A } });
  h.vinculos = [
    { id: "v1", organization_id: ORG_A, user_id: PESSOA, revoked_at: null },
    { id: "v2", organization_id: ORG_B, user_id: "so-na-b", revoked_at: null },
    { id: "v3", organization_id: ORG_A, user_id: "revogada", revoked_at: "2026-12-01T00:00:00Z" },
  ];
  h.daInstalacao = [];
  h.tabelaForaDoAr = null;
  h.devendoCodigo = false;
  h.emails = { [PESSOA]: "pessoa@a.test", "so-na-b": "b@b.test", revogada: "r@a.test" };
});

describe("destrancar o login de um membro", () => {
  it("destranca, exige admin e registra quem fez", async () => {
    const res = await destrancar(PESSOA);
    expect(res.status).toBe(200);
    expect(h.requireRole).toHaveBeenCalledWith("admin", expect.anything());
    expect(h.destrancar).toHaveBeenCalledWith(PESSOA, "pessoa@a.test");
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "member.login_unlocked",
        actorUserId: ADMIN,
        organizationId: ORG_A,
        metadata: { target_user_id: PESSOA },
      }),
    );
  });

  it.each(["so-na-b", "revogada", "inexistente"])("%s: 404, sem tocar na conta", async (id) => {
    const res = await destrancar(id);
    expect(res.status).toBe(404);
    expect(h.destrancar).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("conta já livre não vira erro nem linha de auditoria", async () => {
    h.destrancar.mockResolvedValueOnce("ja_livre");
    const res = await destrancar(PESSOA);
    expect((await res.json()).data.already_unlocked).toBe(true);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("banco que não confirmou é 500, nunca sucesso", async () => {
    h.destrancar.mockResolvedValueOnce("falhou");
    expect((await destrancar(PESSOA)).status).toBe(500);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("quem não é admin e quem só acompanha não destrancam", async () => {
    h.requireRole.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await destrancar(PESSOA)).status).toBe(403);
    h.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await destrancar(PESSOA)).status).toBe(403);
    expect(h.destrancar).not.toHaveBeenCalled();
  });
});

describe("conta que vale fora da empresa", () => {
  const emOutraEmpresa = () => h.vinculos.push({ id: "v9", organization_id: ORG_B, user_id: PESSOA, revoked_at: null });
  const ator = (user: object) =>
    h.requireRole.mockResolvedValue({ ok: true, user: { id: ADMIN, idioma: "pt-BR", ...user }, org: { orgId: ORG_A } });
  const donoDaInstalacao = { is_platform_admin: true, platform_admin_scope: "full" };

  async function recusada() {
    const res = await destrancar(PESSOA);
    expect(res.status).toBe(403);
    const corpo = JSON.stringify(await res.json());
    expect(corpo).toContain("administrador da instalação");
    expect(corpo).not.toContain(ORG_B);
    expect(h.destrancar).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  }

  it("com acesso ativo em outra organização: recusa sem dizer qual", async () => {
    emOutraEmpresa();
    await recusada();
  });

  it("administrador da instalação: recusa", async () => {
    h.daInstalacao = [{ user_id: PESSOA, revoked_at: null }];
    await recusada();
  });

  it("vínculo e papel já revogados não contam", async () => {
    h.vinculos.push({ id: "v9", organization_id: ORG_B, user_id: PESSOA, revoked_at: "2026-12-01T00:00:00Z" });
    h.daInstalacao = [{ user_id: PESSOA, revoked_at: "2026-12-01T00:00:00Z" }];
    expect((await destrancar(PESSOA)).status).toBe(200);
  });

  it("a própria pessoa se destranca", async () => {
    emOutraEmpresa();
    h.daInstalacao = [{ user_id: PESSOA, revoked_at: null }];
    ator({ id: PESSOA });
    expect((await destrancar(PESSOA)).status).toBe(200);
    expect(h.destrancar).toHaveBeenCalled();
  });

  it("o administrador da instalação destranca", async () => {
    emOutraEmpresa();
    ator(donoDaInstalacao);
    expect((await destrancar(PESSOA)).status).toBe(200);
  });

  it.each([
    ["só de leitura", { is_platform_admin: true, platform_admin_scope: "support_readonly" }, false],
    ["acompanhando a empresa", { ...donoDaInstalacao, support: { status: "active" } }, false],
    ["que ainda deve o código do segundo fator", donoDaInstalacao, true],
  ])("administrador da instalação %s: vale a regra da empresa", async (_n, user, devendoCodigo) => {
    emOutraEmpresa();
    ator(user);
    h.devendoCodigo = devendoCodigo;
    await recusada();
  });

  it.each(["user_organizations", "platform_admins"])("falha ao ler %s recusa", async (tabela) => {
    h.tabelaForaDoAr = tabela;
    expect((await destrancar(PESSOA)).status).toBe(500);
    expect(h.destrancar).not.toHaveBeenCalled();
  });
});
