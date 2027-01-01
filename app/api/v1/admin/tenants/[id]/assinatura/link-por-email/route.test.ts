import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import type { ApiError } from "@/lib/api/types";
import { EscritaDePlatformAdminNegada } from "@/lib/auth/recusa-de-escrita-de-admin";
import { bancoFalso, type BancoFalso } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  suporte: vi.fn(),
  escrita: vi.fn(),
  audit: vi.fn(),
  enviar: vi.fn(),
  destinatario: vi.fn(),
  configurado: vi.fn(),
  teto: vi.fn(),
  banco: undefined as unknown as BancoFalso,
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.suporte }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (original) => ({
  ...(await original<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdminEscrita: h.escrita,
}));
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<typeof import("@/lib/instalacao/modulos")>()),
  moduloLigado: async () => true,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: h.teto }));
vi.mock("@/lib/i18n/idioma-do-aviso", () => ({ idiomaDoAviso: async () => "pt-BR" }));
vi.mock("@/lib/email/roteador", () => ({ emailConfigurado: h.configurado, sendEmail: vi.fn() }));
vi.mock("@/lib/cobranca/emails", () => ({
  emailDoAdminDaEmpresa: h.destinatario,
  enviarLinkDePagamento: h.enviar,
}));

import { POST } from "./route";

const TENANT = "bbbbbbbb-0000-4000-8000-000000000001";
const FATURA = "https://pagar.example.com/fatura";
let linha: Record<string, unknown> | null;
const chamar = (corpo: unknown = {}) =>
  POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(corpo) }), {
    params: Promise.resolve({ id: TENANT }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.suporte.mockResolvedValue(null);
  h.escrita.mockResolvedValue({ user: { id: "dono" }, platformAdmin: { scope: "full" } });
  h.configurado.mockResolvedValue(true);
  h.destinatario.mockResolvedValue("cliente@example.com");
  h.teto.mockResolvedValue({ allowed: true });
  h.enviar.mockResolvedValue({ ok: true, via: "smtp" });
  linha = { link_de_pagamento: FATURA, checkout_url: null, checkout_expira_em: null };
  h.banco = bancoFalso(() => ({ data: linha }));
});

describe("POST /admin/tenants/[id]/assinatura/link-por-email", () => {
  it("manda o link gravado ao administrador da empresa e audita sem o endereço", async () => {
    expect((await chamar()).status).toBe(200);
    expect(h.enviar).toHaveBeenCalledWith(expect.objectContaining({ id: TENANT }), "cliente@example.com", FATURA);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "cobranca.link_enviado_por_email", organizationId: TENANT }),
    );
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("cliente@example.com");
  });

  it("ignora link e destinatário vindos do corpo", async () => {
    await chamar({ link: "https://golpe.example.com", para: "outro@example.com" });
    expect(h.enviar).toHaveBeenCalledWith(expect.anything(), "cliente@example.com", FATURA);
  });

  it("o link recém-gerado vence o antigo; vencido, vale a fatura", async () => {
    const novo = "https://pagar.example.com/novo";
    const em = (ms: number) => new Date(Date.now() + ms).toISOString();
    linha = { link_de_pagamento: FATURA, checkout_url: novo, checkout_expira_em: em(60_000) };
    await chamar();
    linha = { ...linha, checkout_expira_em: em(-60_000) };
    await chamar();
    expect(h.enviar.mock.calls.map((c) => c[2])).toEqual([novo, FATURA]);
  });

  it.each([
    ["sem e-mail configurado", () => void h.configurado.mockResolvedValue(false), 503],
    ["sem link em aberto", () => void (linha = null), 409],
    ["link que não é https", () => void (linha = { link_de_pagamento: "javascript:alert(1)" }), 409],
    ["empresa sem e-mail", () => void h.destinatario.mockResolvedValue(null), 409],
    ["e-mail inválido", () => void h.destinatario.mockResolvedValue("x@"), 409],
    ["muitos envios", () => void h.teto.mockResolvedValue({ allowed: false }), 429],
  ])("%s: não envia", async (_caso, preparar, status) => {
    preparar();
    expect((await chamar()).status).toBe(status);
    expect(h.enviar).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("suporte só leitura é barrado antes de tudo", async () => {
    h.suporte.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await chamar()).status).toBe(403);
    expect(h.escrita).not.toHaveBeenCalled();
  });

  it("dono só leitura é barrado antes do envio e do teto", async () => {
    h.escrita.mockRejectedValue(new EscritaDePlatformAdminNegada("forbidden_scope"));
    expect((await chamar()).status).toBe(403);
    expect(h.teto).not.toHaveBeenCalled();
    expect(h.enviar).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("provedor recusou: 502, nada auditado", async () => {
    h.enviar.mockResolvedValue({ ok: false, error: "send_failed" });
    expect((await chamar()).status).toBe(502);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("provedor recusou pelo botão: o apiClient não repete, e o clique gasta UMA vaga do teto", async () => {
    // O botão chama `apiClient.post`, que repete escrita com 503 (`lib/api/retentativa.ts`).
    // Pelo cliente de verdade: com 503 aqui seriam 3 POSTs, 3 vagas e até 3 e-mails.
    h.enviar.mockResolvedValue({ ok: false, error: "send_failed" });
    const fetchFalso = vi.fn(() => chamar());
    vi.stubGlobal("fetch", fetchFalso);
    let erro: unknown;
    try {
      erro = await apiClient.post(`/api/v1/admin/tenants/${TENANT}/assinatura/link-por-email`, {}).catch((e: unknown) => e);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchFalso, "o apiClient repetiu o POST").toHaveBeenCalledTimes(1);
    expect(h.teto, "o clique gastou mais de uma vaga").toHaveBeenCalledTimes(1);
    expect(h.enviar).toHaveBeenCalledTimes(1);
    expect((erro as ApiError).status).toBe(502);
  });
});
