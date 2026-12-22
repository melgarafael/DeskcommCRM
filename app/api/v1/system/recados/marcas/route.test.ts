// @vitest-environment node
/**
 * PATCH /api/v1/system/recados/marcas (desenho: C12). Quem vê está em
 * `../route.test.ts`; aqui, o corpo, o resultado e a auditoria só quando mudou.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as GuardaDePlatformAdmin from "@/lib/auth/requirePlatformAdmin";

const h = vi.hoisted(() => ({
  audit: vi.fn(),
  marcas: vi.fn(),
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
vi.mock("@/lib/recados/acoes", () => ({ marcarRecados: h.marcas }));

import { PATCH } from "./route";

const patch = (corpo: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/v1/system/recados/marcas", {
      method: "PATCH",
      headers: { "x-request-id": "req-1" },
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.marcas.mockResolvedValue({ ok: true, mudou: true, aplicadas: { a: "visto" } });
});

describe("corpo", () => {
  it.each([
    ["sem marcas", {}],
    ["marcas vazio", { marcas: {} }],
    ["marca que a tela não pede", { marcas: { a: "anunciado" } }],
    ["marcas demais", { marcas: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`r${i}`, "visto"])) }],
    ["campo a mais", { marcas: { a: "visto" }, todos: true }],
    ["JSON quebrado", "{"],
  ])("%s → 400 validation_failed, nada gravado", async (_caso, corpo) => {
    const res = await patch(corpo);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(h.marcas).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("resultado e auditoria", () => {
  it("mudou → 200 e audita { marcas: aplicadas }, com o ator", async () => {
    const res = await patch({ marcas: { a: "visto", fora: "visto" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { mudou: true, aplicadas: { a: "visto" } } });
    expect(h.marcas).toHaveBeenCalledWith({ a: "visto", fora: "visto" }, "dono");
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "recados.marcado",
        actorUserId: "dono",
        requestId: "req-1",
        metadata: { marcas: { a: "visto" } },
      }),
    );
  });

  it("nada mudou → 200 mudou:false e NÃO audita", async () => {
    h.marcas.mockResolvedValueOnce({ ok: true, mudou: false, aplicadas: {} });
    const res = await patch({ marcas: { a: "visto" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { mudou: false, aplicadas: {} } });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("erro_interno → 500 internal_error, sem auditar", async () => {
    h.marcas.mockResolvedValueOnce({ ok: false, motivo: "erro_interno" });
    const res = await patch({ marcas: { a: "visto" } });
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal_error");
    expect(h.audit).not.toHaveBeenCalled();
  });
});
