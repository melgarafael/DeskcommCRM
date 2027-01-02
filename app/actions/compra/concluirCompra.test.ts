import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ concluir: vi.fn(), permitido: true }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "190.0.0.1", "x-request-id": "req-1" }) }));
vi.mock("@/lib/cobranca/compra-direta", () => ({ concluirCompraDireta: h.concluir }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: h.permitido }) }));

import { concluirCompra } from "./concluirCompra";

const checkout_id = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.clearAllMocks();
  h.permitido = true;
});

describe("concluirCompra", () => {
  it("⭐ pronta: devolve só o começo do e-mail, e nunca o id da empresa", async () => {
    h.concluir.mockResolvedValue({ tipo: "pronta", organizationId: "org-1", email: "ana.gomez@loja.com", contaNova: true, emailEnviado: true });
    const r = await concluirCompra({ checkout_id, fuso: "America/Asuncion" });
    expect(r).toEqual({ estado: "pronta", email: "an***@loja.com", conta_nova: true, email_enviado: true });
    expect(h.concluir).toHaveBeenCalledWith(expect.anything(), { checkoutRef: checkout_id, fuso: "America/Asuncion", requestId: "req-1" });
  });

  it("id torto não chega ao provedor; falha vira 'falhou' sem vazar o motivo; limite por endereço", async () => {
    expect(await concluirCompra({ checkout_id: "x" })).toEqual({ estado: "nao_encontrada" });
    expect(h.concluir).not.toHaveBeenCalled();
    h.concluir.mockRejectedValue(new Error("detalhe interno"));
    expect(await concluirCompra({ checkout_id })).toEqual({ estado: "falhou" });
    h.permitido = false;
    expect(await concluirCompra({ checkout_id })).toEqual({ estado: "tentativas" });
  });
});
