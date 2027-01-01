// @vitest-environment node
/**
 * POST /api/v1/system/recados/faixa (desenho: C5a, C12). Quem vê está em
 * `../route.test.ts`; aqui, o corpo, o resultado e a auditoria só quando mudou.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as GuardaDePlatformAdmin from "@/lib/auth/requirePlatformAdmin";

const h = vi.hoisted(() => ({
  audit: vi.fn(),
  faixa: vi.fn(),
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
vi.mock("@/lib/recados/acoes", () => ({ registrarEventoDaFaixa: h.faixa }));

import { POST } from "./route";

const post = (corpo: unknown) =>
  POST(
    new NextRequest("http://localhost/api/v1/system/recados/faixa", {
      method: "POST",
      headers: { "x-request-id": "req-1" },
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.faixa.mockResolvedValue({ ok: true, mudou: true, ids: ["a"] });
});

describe("corpo", () => {
  it.each([
    ["evento desconhecido", { evento: "vista", ids: ["a"] }],
    ["sem ids", { evento: "exibida" }],
    ["ids vazio", { evento: "exibida", ids: [] }],
    ["id vazio", { evento: "exibida", ids: [""] }],
    ["ids demais", { evento: "exibida", ids: Array.from({ length: 31 }, (_, i) => `r${i}`) }],
    ["campo a mais", { evento: "exibida", ids: ["a"], tipo: "aviso" }],
    ["JSON quebrado", "{"],
  ])("%s → 400 validation_failed, nada gravado", async (_caso, corpo) => {
    const res = await post(corpo);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(h.faixa).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("resultado e auditoria", () => {
  it("mudou → 200 e audita { evento, ids aceitos }, com o ator", async () => {
    const res = await post({ evento: "exibida", ids: ["a", "de-outra-faixa"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { mudou: true, ids: ["a"] } });
    expect(h.faixa).toHaveBeenCalledWith("exibida", ["a", "de-outra-faixa"], "dono");
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "recados.faixa",
        actorUserId: "dono",
        requestId: "req-1",
        metadata: { evento: "exibida", ids: ["a"] },
      }),
    );
  });

  it("nada mudou → 200 mudou:false e NÃO audita", async () => {
    h.faixa.mockResolvedValueOnce({ ok: true, mudou: false, ids: [] });
    const res = await post({ evento: "encerrada", ids: ["a"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { mudou: false, ids: [] } });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("erro_interno → 500 internal_error, sem auditar", async () => {
    h.faixa.mockResolvedValueOnce({ ok: false, motivo: "erro_interno" });
    const res = await post({ evento: "exibida", ids: ["a"] });
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal_error");
    expect(h.audit).not.toHaveBeenCalled();
  });
});
