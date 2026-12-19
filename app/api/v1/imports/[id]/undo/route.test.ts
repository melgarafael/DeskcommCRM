// @vitest-environment node
/**
 * GET/POST /api/v1/imports/[id]/undo (A24): só administrador, só sessão de pessoa. A prévia (GET)
 * não apaga; o POST apaga, registra a auditoria com contagens e nunca com nomes.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as RouteHelpers from "@/lib/crm-b2b/route-helpers";
import type * as ImportUndo from "@/lib/crm-b2b/import-undo";

const h = vi.hoisted(() => ({
  papelPedido: [] as string[],
  ator: { type: "user", id: "11111111-1111-4111-8111-111111111111" } as { type: string; id: string },
  planejar: vi.fn(),
  desfazer: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => h.audit(...a) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ admin: true }) }));
vi.mock("@/lib/crm-b2b/route-helpers", async (original) => ({
  ...(await original<typeof RouteHelpers>()),
  seModuloB2bDesligado: vi.fn(async () => null),
}));
vi.mock("@/lib/api/auth-dual", () => ({
  tetoDeEscritaDoToken: vi.fn(async () => null),
  resolveAuthDual: vi.fn(async (_req: unknown, opts: { role: string }) => {
    h.papelPedido.push(opts.role);
    return { ok: true, organizationId: "22222222-2222-4222-8222-222222222222", actor: h.ator, idioma: "pt-BR" };
  }),
}));
vi.mock("@/lib/crm-b2b/import-undo", async (original) => ({
  ...(await original<typeof ImportUndo>()),
  planejarDesfazer: (...a: unknown[]) => h.planejar(...a),
  desfazerImportacao: (...a: unknown[]) => h.desfazer(...a),
}));

import { GET, POST } from "./route";

const ctx = { params: Promise.resolve({ id: "33333333-3333-4333-8333-333333333333" }) };
const req = (metodo: string) =>
  new NextRequest("http://localhost/api/v1/imports/x/undo", { method: metodo });

beforeEach(() => {
  h.papelPedido.length = 0;
  h.ator = { type: "user", id: "11111111-1111-4111-8111-111111111111" };
  h.planejar.mockReset();
  h.desfazer.mockReset();
  h.audit.mockReset();
});

describe("/api/v1/imports/[id]/undo", () => {
  it("pede papel de administrador nos dois verbos", async () => {
    h.planejar.mockResolvedValue({ contatos: [], pessoas: [], empresas: [], mantidos: [] });
    h.desfazer.mockResolvedValue({ apagados: { contatos: 0, pessoas: 0, empresas: 0 }, mantidos: [] });
    await GET(req("GET"), ctx);
    await POST(req("POST"), ctx);
    expect(h.papelPedido).toEqual(["admin", "admin"]);
  });

  it("token de servidor não desfaz nem espia", async () => {
    h.ator = { type: "api_token", id: "tok" };
    expect((await GET(req("GET"), ctx)).status).toBe(403);
    expect((await POST(req("POST"), ctx)).status).toBe(403);
    expect(h.planejar).not.toHaveBeenCalled();
    expect(h.desfazer).not.toHaveBeenCalled();
  });

  it("a prévia devolve só contagens e o que fica, e não apaga nada", async () => {
    h.planejar.mockResolvedValue({
      contatos: ["c1", "c2"],
      pessoas: ["p1"],
      empresas: [],
      mantidos: [{ tipo: "empresa", id: "e1", motivo: "ja_existia" }],
    });
    const res = await GET(req("GET"), ctx);
    const json = await res.json();
    expect(json.data.apagaria).toEqual({ contatos: 2, pessoas: 1, empresas: 0 });
    expect(json.data.mantidos).toEqual([{ tipo: "empresa", id: "e1", motivo: "ja_existia" }]);
    expect(h.desfazer).not.toHaveBeenCalled();
  });

  it("o POST apaga e audita só com contagens", async () => {
    h.desfazer.mockResolvedValue({
      apagados: { contatos: 2, pessoas: 1, empresas: 1 },
      mantidos: [{ tipo: "contato", id: "c9", motivo: "tem_atividade" }],
    });
    const res = await POST(req("POST"), ctx);
    expect(res.status).toBe(200);
    expect(h.audit).toHaveBeenCalledTimes(1);
    const entrada = h.audit.mock.calls[0]?.[0] as { action: string; metadata: Record<string, unknown> };
    expect(entrada.action).toBe("imports.undone");
    expect(entrada.metadata).toEqual({
      apagados: { contatos: 2, pessoas: 1, empresas: 1 },
      mantidos: 1,
      motivos: { tem_atividade: 1 },
    });
  });

  it("o desfazer que falha no meio audita o que já saiu, marcado como parcial", async () => {
    const { DesfazerImportacaoErro } = await import("@/lib/crm-b2b/import-undo");
    h.desfazer.mockRejectedValue(
      new DesfazerImportacaoErro("falha", "people: timeout", { contatos: 3, pessoas: 0, empresas: 0 }),
    );
    const res = await POST(req("POST"), ctx);
    expect(res.status).toBe(500);
    expect(h.audit).toHaveBeenCalledTimes(1);
    const entrada = h.audit.mock.calls[0]?.[0] as { action: string; metadata: Record<string, unknown> };
    expect(entrada.action).toBe("imports.undone");
    expect(entrada.metadata).toEqual({ apagados: { contatos: 3, pessoas: 0, empresas: 0 }, parcial: true });
  });

  it("falha antes de apagar qualquer coisa não audita (não houve mutação)", async () => {
    const { DesfazerImportacaoErro } = await import("@/lib/crm-b2b/import-undo");
    h.desfazer.mockRejectedValueOnce(new DesfazerImportacaoErro("falha", "orders: erro"));
    expect((await POST(req("POST"), ctx)).status).toBe(500);
    h.desfazer.mockRejectedValueOnce(
      new DesfazerImportacaoErro("falha", "contacts: erro", { contatos: 0, pessoas: 0, empresas: 0 }),
    );
    expect((await POST(req("POST"), ctx)).status).toBe(500);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("lote já desfeito vira 409 e não audita", async () => {
    const { DesfazerImportacaoErro } = await import("@/lib/crm-b2b/import-undo");
    h.desfazer.mockRejectedValue(new DesfazerImportacaoErro("ja_desfeito", "Esta importação já foi desfeita."));
    const res = await POST(req("POST"), ctx);
    expect(res.status).toBe(409);
    expect(h.audit).not.toHaveBeenCalled();
  });
});
