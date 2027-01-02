import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ORG_ID = "22222222-2222-4222-8222-222222222222";

const rpc = vi.fn();
const politica = vi.fn();
vi.mock("@/lib/instalacao/politica-assistente", () => ({
  lerPoliticaAssistente: () => politica(),
}));

async function patch(corpo: unknown): Promise<Response> {
  const { PATCH } = await import("./route");
  return PATCH(
    new NextRequest("http://localhost/api/v1/settings/assistente-do-crm", {
      method: "PATCH",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(moduloLigado).mockResolvedValue(true);
  rpc.mockReset();
  politica.mockResolvedValue({ politica: "individual" });
  vi.mocked(createAdminClient).mockReturnValue({ rpc } as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG_ID },
  } as never);
});

describe("chave do assistente por empresa", () => {
  const corpo = { enabled: true, organizacao_da_aba: ORG_ID };
  it.each(["desligado", null])("recusa uma aba antiga sob a política %s", async (valor) => {
    politica.mockResolvedValueOnce(valor && { politica: valor });
    expect((await patch(corpo)).status).toBe(valor ? 409 : 500);
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("o suporte em modo de leitura não altera a empresa nem emite auditoria", async () => {
    vi.mocked(requireSupportWrite).mockResolvedValueOnce(fail("forbidden", "Suporte somente leitura.", 403));
    expect((await patch(corpo)).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    ["individual", true],
    ["individual", false],
    ["todas", true],
    ["todas", false],
  ] as const)(
    "na política %s, salva %s somente para a empresa da sessão e audita após conferir",
    async (valor, enabled) => {
      politica.mockResolvedValueOnce({ politica: valor });
      rpc.mockResolvedValue({ data: enabled, error: null });
      const resposta = await patch({ ...corpo, enabled });
      expect(resposta.status).toBe(200);
      expect((await resposta.json()).data).toEqual({ enabled });
      expect(rpc).toHaveBeenCalledWith("fn_studio_configurar_empresa", {
        p_organization_id: ORG_ID,
        p_enabled: enabled,
      });
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: ORG_ID,
          action: "assistant.enabled_changed",
          metadata: { enabled },
        }),
      );
    },
  );
  it("recusa empresa trocada e módulo ausente antes de gravar", async () => {
    expect(
      (await patch({ ...corpo, organizacao_da_aba: "33333333-3333-4333-8333-333333333333" }))
        .status,
    ).toBe(409);
    vi.mocked(moduloLigado).mockResolvedValueOnce(false);
    expect((await patch(corpo)).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("não confirma uma gravação sem linha, com erro ou com outro valor", async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ error: {} })
      .mockResolvedValueOnce({ data: false });
    for (const status of [409, 500, 500]) expect((await patch(corpo)).status).toBe(status);
    expect(audit).not.toHaveBeenCalled();
  });
  it("exige administrador e um valor booleano", async () => {
    expect((await patch({ ...corpo, enabled: "true" })).status).toBe(422);
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 403 }),
    } as never);
    expect((await patch(corpo)).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(
      "admin",
      expect.objectContaining({ resource: "organizations" }),
    );
    expect(audit).not.toHaveBeenCalled();
  });
});
