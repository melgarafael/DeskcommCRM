/**
 * ADMINISTRADOR COM ALCANCE POR ÁREAS — fatia 1 (issue #6239, item 3 da #6103).
 *
 * Prova os dois lados na rota de uma área (`canais`):
 *  - administrador com `alcance` fora da lista leva 403 `forbidden_area` e a
 *    rota nem chega a abrir o cliente administrativo;
 *  - administrador com a área na lista (ou com `alcance` nulo, o completo)
 *    atravessa o gate e segue o fluxo da rota.
 * Também prova a falha fechada da rota de administrador que ainda não declara
 * a sua área, e que `agent`/`manager` não mudam.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { POST } from "@/app/api/v1/channels/webchat/girar/route";
import { POST as convidar } from "@/app/api/v1/team/invite/route";
import { POST as criarToken } from "@/app/api/v1/settings/api-tokens/route";
import { AREAS_DE_ALCANCE, alcancaArea } from "@/lib/auth/alcance";
import { requireRole } from "@/lib/auth/require-role";
import { loadAuthUser, orgAtivaSemPortao } from "@/lib/auth/server";
import type { AuthUser, Role } from "@/lib/auth/types";
import { audit } from "@/lib/audit";
import { chatNoSiteLigado } from "@/lib/channels/webchat/modulo";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { NAV_GROUPS } from "@/lib/navigation/catalogo";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/server", () => ({
  mfaEmDivida: vi.fn(async () => false),
  mfaEmDividaEstrita: vi.fn(async () => false),
  loadAuthUser: vi.fn(),
  orgAtivaSemPortao: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/channels/webchat/modulo", () => ({ chatNoSiteLigado: vi.fn(async () => false) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => false),
}));

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

function userFixture(role: Role): AuthUser {
  return {
    id: USER_ID,
    email: "user@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    platform_admin_scope: null,
    idioma: "pt-BR" as const,
    organizations: [
      { organization_id: ORG_ID, organization_name: "Org", role, org_status: "active" },
    ],
  };
}

/** Sessão com papel efetivo e `alcance` (null = administrador completo). */
function sessao(role: Role, alcance: string[] | null) {
  vi.mocked(loadAuthUser).mockResolvedValue(userFixture(role));
  vi.mocked(orgAtivaSemPortao).mockResolvedValue({
    orgId: ORG_ID,
    name: "Org",
    role,
    org_status: "active",
  });
  vi.mocked(createClient).mockResolvedValue({
    rpc: vi.fn(async (fn: string) => {
      if (fn === "fn_user_role_in_org") return { data: role, error: null };
      if (fn === "fn_user_alcance_in_org") return { data: alcance, error: null };
      return { data: null, error: null };
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  vi.mocked(createAdminClient).mockReturnValue({} as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(chatNoSiteLigado).mockResolvedValue(false);
});

describe("alcance do administrador — helper único", () => {
  it("as áreas são exatamente os ids de NAV_GROUPS (sem o grupo gerado `modulos`)", () => {
    expect([...AREAS_DE_ALCANCE]).toEqual(
      NAV_GROUPS.map((g) => g.id).filter((id) => id !== "modulos"),
    );
  });

  it("alcance nulo = administrador completo: alcança qualquer área e rota sem área", () => {
    expect(alcancaArea(null, "canais")).toBe(true);
    expect(alcancaArea(undefined, "organizacao")).toBe(true);
    expect(alcancaArea(null, undefined)).toBe(true);
  });

  it("lista: alcança só a área declarada que está nela; rota sem área falha fechada", () => {
    expect(alcancaArea(["crm", "canais"], "canais")).toBe(true);
    expect(alcancaArea(["crm", "canais"], "ia")).toBe(false);
    expect(alcancaArea(["crm"], undefined)).toBe(false);
    expect(alcancaArea([], "canais")).toBe(false);
  });
});

describe("requireRole — 403 forbidden_area só para admin com limites", () => {
  it("admin com lista que não inclui a área → 403 forbidden_area + audit", async () => {
    sessao("admin", ["crm"]);
    const res = await requireRole("admin", { area: "canais", resource: "channels_webchat" });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.response.status).toBe(403);
    expect((await res.response.json()).error.code).toBe("forbidden_area");
    expect(audit).toHaveBeenCalledTimes(1);
    const entry = vi.mocked(audit).mock.calls[0]![0];
    expect(entry.action).toBe("authz.denied");
    expect(entry.metadata).toEqual({
      reason: "forbidden_area",
      area: "canais",
      effective_role: "admin",
    });
  });

  it("admin com lista e rota sem área → 403 forbidden_area (falha fechada)", async () => {
    sessao("admin", ["canais"]);
    const res = await requireRole("admin");
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.response.status).toBe(403);
    expect((await res.response.json()).error.code).toBe("forbidden_area");
  });

  it("admin com a área na lista (ou alcance nulo) passa", async () => {
    sessao("admin", ["canais"]);
    expect((await requireRole("admin", { area: "canais" })).ok).toBe(true);

    sessao("admin", null);
    expect((await requireRole("admin", { area: "canais" })).ok).toBe(true);
    expect((await requireRole("admin")).ok).toBe(true);
  });

  it("manager e agent não mudam pelo alcance", async () => {
    sessao("manager", ["crm"]);
    expect((await requireRole("manager", { area: "canais" })).ok).toBe(true);

    sessao("agent", ["crm"]);
    expect((await requireRole("agent", { area: "canais" })).ok).toBe(true);
  });

  it("admin com lista chamando rota de atendente (agent/viewer sem área) → 403 forbidden_area (decisão A)", async () => {
    // Decisão de direção A (mantenedor, 19/12): a recusa vale para QUALQUER
    // rota sem área, inclusive as de atendente/leitura, enquanto a rota não
    // declara a área. Se um dia recortar por `min === "admin"`, este teste cai.
    sessao("admin", ["atendimento"]);
    for (const min of ["agent", "viewer"] as const) {
      const res = await requireRole(min);
      expect(res.ok).toBe(false);
      if (res.ok) throw new Error("unreachable");
      expect(res.response.status).toBe(403);
      expect((await res.response.json()).error.code).toBe("forbidden_area");
    }
  });
});

describe("ninguém dá mais do que tem — admin com lista fica barrado nas rotas ainda sem área", () => {
  it("convite de equipe (team/invite, admin sem área) → 403 forbidden_area", async () => {
    sessao("admin", ["canais"]);
    const res = await convidar(
      new NextRequest("http://localhost/api/v1/team/invite", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_area");
  });

  it("criação de token (settings/api-tokens, admin sem área) → 403 forbidden_area", async () => {
    sessao("admin", ["canais"]);
    const res = await criarToken(
      new NextRequest("http://localhost/api/v1/settings/api-tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_area");
  });
});

describe("rota de canais (/api/v1/channels/webchat/girar) — os dois lados", () => {
  const req = () =>
    new NextRequest("http://localhost/api/v1/channels/webchat/girar", { method: "POST" });

  it("admin com alcance fora de `canais` recebe 403 forbidden_area e não abre o cliente admin", async () => {
    sessao("admin", ["atendimento", "crm"]);
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_area");
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("admin com `canais` no alcance atravessa o gate e segue a rota", async () => {
    sessao("admin", ["canais"]);
    const res = await POST(req());
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
    expect(createAdminClient).toHaveBeenCalledTimes(1);
  });

  it("admin completo (alcance nulo) atravessa o gate como hoje", async () => {
    sessao("admin", null);
    const res = await POST(req());
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
  });
});
