// @vitest-environment node
/**
 * POST /api/v1/system/recados/estreia (desenho: C5, C12). Quem vê está em
 * `../route.test.ts`; aqui, o corpo, o resultado e a auditoria só na primeira gravação.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as GuardaDePlatformAdmin from "@/lib/auth/requirePlatformAdmin";

const h = vi.hoisted(() => ({
  audit: vi.fn(),
  estreia: vi.fn(),
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/server", () => ({
  mfaEmDivida: async () => false,
  loadAuthUser: async () => ({ id: "dono", is_platform_admin: true, platform_admin_scope: "full", support: null }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof GuardaDePlatformAdmin>()),
  requirePlatformAdminEscrita: async () => ({}),
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/recados/chaves", () => ({ canalAtivo: () => true }));
vi.mock("@/lib/branding/instalacao", () => ({ marcaDaInstalacaoOuErro: async () => null }));
vi.mock("@/lib/recados/acoes", () => ({ registrarEventoDaEstreia: h.estreia }));

import { POST } from "./route";

const post = (corpo: unknown) =>
  POST(
    new NextRequest("http://localhost/api/v1/system/recados/estreia", {
      method: "POST",
      headers: { "x-request-id": "req-1" },
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.estreia.mockResolvedValue({ ok: true, gravou: true });
});

describe("corpo", () => {
  it.each([
    ["evento desconhecido", { evento: "qualquer" }],
    ["sem evento", {}],
    ["campo a mais", { evento: "aviso_exibido", extra: 1 }],
    ["JSON quebrado", "{"],
  ])("%s → 400 validation_failed, nada gravado", async (_caso, corpo) => {
    const res = await post(corpo);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(h.estreia).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("resultado e auditoria", () => {
  it.each(["aviso_exibido", "estreia_fechada", "apresentacao_aberta", "pediu_para_ver"])(
    "%s, primeira gravação → 200 gravou:true e audita recados.estreia",
    async (evento) => {
      const res = await post({ evento });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { gravou: true } });
      expect(h.estreia).toHaveBeenCalledWith(evento);
      expect(h.audit).toHaveBeenCalledTimes(1);
      expect(h.audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "recados.estreia",
          actorUserId: "dono",
          requestId: "req-1",
          metadata: { evento },
          actingAsPlatformAdmin: true,
        }),
      );
    },
  );

  it("o evento repetido (gravou:false) responde 200 e NÃO audita", async () => {
    h.estreia.mockResolvedValueOnce({ ok: true, gravou: false });
    const res = await post({ evento: "aviso_exibido" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { gravou: false } });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("erro_interno → 500 internal_error, sem auditar", async () => {
    h.estreia.mockResolvedValueOnce({ ok: false, motivo: "erro_interno" });
    const res = await post({ evento: "aviso_exibido" });
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal_error");
    expect(res.headers.get("X-Request-Id")).toBe("req-1");
    expect(h.audit).not.toHaveBeenCalled();
  });
});
