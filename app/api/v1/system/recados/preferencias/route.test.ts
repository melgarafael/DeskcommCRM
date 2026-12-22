// @vitest-environment node
/**
 * PATCH /api/v1/system/recados/preferencias (desenho: C6, C12). Quem vê está em
 * `../route.test.ts`; aqui, o corpo, o 409 da chave travada e a auditoria só
 * quando o estado efetivo mudou.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as GuardaDePlatformAdmin from "@/lib/auth/requirePlatformAdmin";

const h = vi.hoisted(() => ({
  audit: vi.fn(),
  preferencias: vi.fn(),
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
vi.mock("@/lib/recados/acoes", () => ({ alterarPreferencias: h.preferencias }));

import { PATCH } from "./route";

const patch = (corpo: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/v1/system/recados/preferencias", {
      method: "PATCH",
      headers: { "x-request-id": "req-1" },
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  );

const TUDO = { geral: true, avisos: true, oportunidades: true };
const SO_AVISOS = { geral: true, avisos: true, oportunidades: false };

beforeEach(() => {
  vi.clearAllMocks();
  h.preferencias.mockResolvedValue({ ok: true, de: TUDO, para: SO_AVISOS, pediuParaVer: false });
});

describe("corpo", () => {
  it.each([
    ["sem origem", { oportunidades: false }],
    ["origem desconhecida", { oportunidades: false, origem: "tela" }],
    ["nenhuma chave", { origem: "configuracoes" }],
    ["chave não booleana", { geral: "desligado", origem: "configuracoes" }],
    ["campo a mais", { geral: false, origem: "configuracoes", marca: "x" }],
    ["JSON quebrado", "{"],
  ])("%s → 400 validation_failed, nada gravado", async (_caso, corpo) => {
    const res = await patch(corpo);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(h.preferencias).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("resultado e auditoria", () => {
  it("estado efetivo mudou → 200 e audita { de, para, origem }, com o ator", async () => {
    const res = await patch({ oportunidades: false, origem: "recado" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { de: TUDO, para: SO_AVISOS, pediu_para_ver: false } });
    expect(h.preferencias).toHaveBeenCalledWith({ oportunidades: false, origem: "recado" }, "dono");
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "recados.preferencias_alteradas",
        actorUserId: "dono",
        requestId: "req-1",
        metadata: { de: TUDO, para: SO_AVISOS, origem: "recado" },
      }),
    );
  });

  it("pedido que não muda nada (de = para) → 200 e NÃO audita", async () => {
    h.preferencias.mockResolvedValueOnce({ ok: true, de: SO_AVISOS, para: SO_AVISOS, pediuParaVer: false });
    const res = await patch({ oportunidades: false, origem: "configuracoes" });
    expect(res.status).toBe(200);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("devolve pediu_para_ver quando ligar em Configurações conta como pedido", async () => {
    const desligado = { geral: false, avisos: false, oportunidades: false };
    h.preferencias.mockResolvedValueOnce({ ok: true, de: desligado, para: SO_AVISOS, pediuParaVer: true });
    const res = await patch({ geral: true, avisos: true, origem: "configuracoes" });
    expect((await res.json()).data.pediu_para_ver).toBe(true);
  });

  it("chave travada pelo .env → 409 recados_travado_pelo_servidor com o interruptor, sem auditar", async () => {
    h.preferencias.mockResolvedValueOnce({ ok: false, motivo: "travado", interruptor: "avisos" });
    const res = await patch({ avisos: true, origem: "configuracoes" });
    expect(res.status).toBe(409);
    const corpo = await res.json();
    expect(corpo.error.code).toBe("recados_travado_pelo_servidor");
    expect(corpo.error.details).toEqual({ interruptor: "avisos" });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("erro_interno → 500 internal_error, sem auditar", async () => {
    h.preferencias.mockResolvedValueOnce({ ok: false, motivo: "erro_interno" });
    const res = await patch({ geral: false, origem: "configuracoes" });
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal_error");
    expect(h.audit).not.toHaveBeenCalled();
  });
});
