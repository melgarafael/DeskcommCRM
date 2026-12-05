import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  org: vi.fn(),
  pode: vi.fn(),
  mfa: vi.fn(),
  suporte: vi.fn(),
  admin: vi.fn(),
  from: vi.fn(),
  upsert: vi.fn(),
  audit: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: mocks.user,
  resolveActiveOrg: mocks.org,
  mfaEmDivida: mocks.mfa,
}));
vi.mock("@/lib/auth/pode-administrar-empresa", () => ({ podeAdministrarEmpresa: mocks.pode }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: mocks.suporte }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/http/ip-do-cliente", () => ({ ipDoCliente: () => null }));

import { salvarDestinosVendaGoogle } from "./salvarDestinosVendaGoogle";

const destino = { google_customer_id: "111-222-3333", google_action_id: "42", enabled: true };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({ id: "ator" });
  mocks.org.mockResolvedValue({ orgId: "org-sessao" });
  mocks.pode.mockReturnValue(true);
  mocks.mfa.mockResolvedValue(false);
  mocks.suporte.mockReturnValue(null);
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.from.mockReturnValue({ upsert: mocks.upsert });
  mocks.admin.mockReturnValue({ from: mocks.from });
});

describe("destinos de venda Google", () => {
  it("grava uma conta normalizada com a organização da sessão, sem tocar as outras contas", async () => {
    expect(
      await salvarDestinosVendaGoogle({ ...destino, google_login_customer_id: "999-999-9999" }),
    ).toEqual({ ok: true });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith("google_ads_purchase_destinations");
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith(
      {
        organization_id: "org-sessao",
        google_customer_id: "1112223333",
        google_login_customer_id: "9999999999",
        google_action_id: "42",
        enabled: true,
        updated_by: "ator",
      },
      { onConflict: "organization_id,google_customer_id" },
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "google_ads_purchase_destinations.updated",
        organizationId: "org-sessao",
        actorUserId: "ator",
        metadata: { google_customer_id: "1112223333", enabled: true },
      }),
    );
    expect(mocks.revalidate).toHaveBeenCalledWith("/app/settings/conversoes");
  });

  it("pausa preservando conta e ação numa única escrita, sem excluir registros", async () => {
    expect(await salvarDestinosVendaGoogle({ ...destino, enabled: false })).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
        google_customer_id: "1112223333",
        google_action_id: "42",
        google_login_customer_id: null,
      }),
      expect.anything(),
    );
    expect(mocks.from).toHaveBeenCalledOnce();
  });

  it.each([
    { google_customer_id: "123" },
    { google_customer_id: "abc1112223333" },
    { google_login_customer_id: "123" },
    { google_action_id: "" },
    { google_action_id: "ação-42" },
    { google_action_id: "1".repeat(33) },
    { organization_id: "outra-organizacao" },
  ])("recusa entrada inválida antes de qualquer acesso (%j)", async (invalida) => {
    expect(await salvarDestinosVendaGoogle({ ...destino, ...invalida })).toEqual({
      ok: false,
      error: "validation_failed",
    });
    expect(mocks.admin).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["user", null, "unauthenticated"],
    ["org", null, "forbidden_tenant"],
    ["pode", false, "forbidden_role"],
    ["mfa", true, "mfa_required"],
    ["suporte", "support_read_only", "forbidden_role"],
  ] as const)("barra a gravação sem autorização: %s", async (mock, valor, erro) => {
    mocks[mock].mockReturnValue(valor);
    expect(await salvarDestinosVendaGoogle(destino)).toEqual({ ok: false, error: erro });
    expect(mocks.admin).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("não anuncia sucesso, audita ou revalida quando o banco recusa a gravação", async () => {
    mocks.upsert.mockResolvedValue({ error: { message: "private database detail" } });
    expect(await salvarDestinosVendaGoogle(destino)).toEqual({
      ok: false,
      error: "erro_ao_gravar",
    });
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});
