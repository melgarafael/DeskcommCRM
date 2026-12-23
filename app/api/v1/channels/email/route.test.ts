import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A ROTA DA CONEXÃO DA CAIXA (#1121, fatia T1b).
 *
 * GET devolve o estado; POST valida com zod e grava; DELETE desconecta. Só
 * `admin` conecta/desconecta, e nenhuma resposta devolve o segredo do webhook
 * — nem em claro, nem cifrado. Erros de domínio viram 4xx com mensagem em
 * português (ou espanhol, conforme o idioma do usuário).
 */
const h = vi.hoisted(() => ({
  role: vi.fn(),
  support: vi.fn(),
  audit: vi.fn(),
  sessao: null as null | {
    id: string;
    emailAddress: string | null;
    displayName: string | null;
    status: string | null;
    webhookPathToken: string | null;
    hasWebhookSecret: boolean;
    archivedAt: string | null;
  },
  conta: null as null | { from_email: string; api_key_last4: string },
  conectar: vi.fn(),
  desconectar: vi.fn(),
  erroLeitura: null as Error | null,
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.support }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/webhooks/url-publica", () => ({ basePublicaDaInstalacao: () => "https://crm.exemplo.com.br" }));
vi.mock("@/lib/email/resend-da-organizacao", () => ({
  estadoDaContaResend: vi.fn(async () => {
    if (h.erroLeitura) throw h.erroLeitura;
    return h.conta;
  }),
}));
vi.mock("@/lib/channels/email/connect", () => ({
  ROTULO_DO_CANAL: "E-mail",
  acharSessaoDoEmail: vi.fn(async () => {
    if (h.erroLeitura) throw h.erroLeitura;
    return h.sessao;
  }),
  conectarEmail: h.conectar,
  desconectarEmail: h.desconectar,
}));

import { DELETE, GET, POST } from "./route";

const URL_ = "https://crm.exemplo.com.br/api/v1/channels/email";
const SEGREDO = "whsec_" + "b".repeat(24);
const ADMIN = {
  ok: true,
  user: { id: "aaaa0000-0000-4000-8000-000000000001", idioma: "pt-BR" },
  org: { orgId: "org-email-rota", role: "admin" },
};
const SESSAO = {
  id: "sess-1",
  emailAddress: "caixa@empresa.com",
  displayName: "caixa@empresa.com",
  status: "WORKING",
  webhookPathToken: "tok123",
  hasWebhookSecret: true,
  archivedAt: null,
};

const reqGet = () => new NextRequest(URL_, { method: "GET" });
const reqPost = (corpo: unknown) =>
  new NextRequest(URL_, { method: "POST", body: JSON.stringify(corpo) });
const reqDelete = () => new NextRequest(URL_, { method: "DELETE" });

beforeEach(() => {
  vi.clearAllMocks();
  h.role.mockResolvedValue(ADMIN);
  h.support.mockResolvedValue(null);
  h.audit.mockResolvedValue(undefined);
  h.sessao = null;
  h.conta = null;
  h.erroLeitura = null;
  h.conectar.mockResolvedValue({
    ok: true,
    channelSessionId: "sess-1",
    emailAddress: "caixa@empresa.com",
    webhookPathToken: "tok123",
    status: "WORKING",
    reactivated: false,
  });
  h.desconectar.mockResolvedValue({
    ok: true,
    channelSessionId: "sess-1",
    emailAddress: "caixa@empresa.com",
  });
});

describe("GET /api/v1/channels/email", () => {
  it("desconectado: estado vazio, conta ausente e nenhum segredo", async () => {
    const r = await GET(reqGet());
    expect(r.status).toBe(200);
    const texto = JSON.stringify(await r.json());
    expect(h.role).toHaveBeenCalledWith("admin", expect.objectContaining({ resource: "channels_email" }));
    const { data } = JSON.parse(texto) as { data: Record<string, unknown> };
    expect(data).toMatchObject({
      label: "E-mail",
      connected: false,
      channel_session_id: null,
      email_address: null,
      status: null,
      webhook_url: null,
      account_ready: false,
      has_webhook_secret: false,
    });
    expect(texto).not.toContain("webhook_secret_encrypted");
  });

  it("conectado: devolve endereço, URL neutra e account_ready sem o segredo", async () => {
    h.sessao = SESSAO;
    h.conta = { from_email: "conta@empresa.com", api_key_last4: "1234" };
    const r = await GET(reqGet());
    expect(r.status).toBe(200);
    const texto = JSON.stringify(await r.json());
    const { data } = JSON.parse(texto) as { data: Record<string, unknown> };
    expect(data).toMatchObject({
      connected: true,
      channel_session_id: "sess-1",
      email_address: "caixa@empresa.com",
      status: "WORKING",
      webhook_url: "https://crm.exemplo.com.br/api/v1/webhooks/channel/tok123",
      account_ready: true,
      has_webhook_secret: true,
    });
    expect(texto).not.toContain("1234");
    expect(texto).not.toContain("from_email");
  });

  it("exige admin: papel insuficiente responde 403", async () => {
    h.role.mockResolvedValue({
      ok: false,
      response: new NextResponse(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
    });
    const r = await GET(reqGet());
    expect(r.status).toBe(403);
  });
});

describe("POST /api/v1/channels/email", () => {
  it("valida com zod: endereço inválido responde 422 sem chamar o domínio", async () => {
    const r = await POST(reqPost({ email_address: "sem-arroba", webhook_secret: SEGREDO }));
    expect(r.status).toBe(422);
    expect(h.conectar).not.toHaveBeenCalled();
  });

  it("grava e devolve o estado com a URL do webhook, sem o segredo", async () => {
    const r = await POST(reqPost({ email_address: "Caixa@Empresa.com", webhook_secret: SEGREDO }));
    expect(r.status).toBe(200);
    const texto = JSON.stringify(await r.json());
    expect(h.conectar).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        organizationId: "org-email-rota",
        endereco: "Caixa@Empresa.com",
        segredoDoWebhook: SEGREDO,
        userId: ADMIN.user.id,
        requestId: expect.any(String),
      }),
    );
    const { data } = JSON.parse(texto) as { data: Record<string, unknown> };
    expect(data).toMatchObject({
      connected: true,
      channel_session_id: "sess-1",
      email_address: "caixa@empresa.com",
      status: "WORKING",
      webhook_url: "https://crm.exemplo.com.br/api/v1/webhooks/channel/tok123",
      account_ready: true,
      has_webhook_secret: true,
    });
    expect(texto).not.toContain(SEGREDO);
    expect(texto).not.toContain('"webhook_secret":');
    expect(texto).not.toContain("webhook_secret_encrypted");
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.connected",
        organizationId: "org-email-rota",
        resourceId: "sess-1",
        metadata: { canal: "email", email_address: "caixa@empresa.com" },
      }),
    );
    expect(JSON.stringify(h.audit.mock.calls[0]?.[0])).not.toContain(SEGREDO);
  });

  it("erro de domínio vira 4xx com mensagem em português", async () => {
    h.conectar.mockResolvedValue({ ok: false, reason: "email_address_in_use", status: 409 });
    const r = await POST(reqPost({ email_address: "caixa@empresa.com", webhook_secret: SEGREDO }));
    expect(r.status).toBe(409);
    const { error } = (await r.json()) as { error: { code: string; message: string } };
    expect(error.message).toMatch(/já está conectada em outra sessão ou empresa/);
    expect(error.message).not.toContain("email_address_in_use");
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("exige admin", async () => {
    h.role.mockResolvedValue({
      ok: false,
      response: new NextResponse(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
    });
    const r = await POST(reqPost({ email_address: "caixa@empresa.com", webhook_secret: SEGREDO }));
    expect(r.status).toBe(403);
    expect(h.conectar).not.toHaveBeenCalled();
  });

  it("respeita o bloqueio de escrita em modo suporte", async () => {
    h.support.mockResolvedValue(
      new NextResponse(JSON.stringify({ error: { code: "support_read_only" } }), { status: 403 }),
    );
    const r = await POST(reqPost({ email_address: "caixa@empresa.com", webhook_secret: SEGREDO }));
    expect(r.status).toBe(403);
    expect(h.conectar).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/v1/channels/email", () => {
  it("desconecta (arquiva) e audita sem segredo", async () => {
    const r = await DELETE(reqDelete());
    expect(r.status).toBe(200);
    expect(h.desconectar).toHaveBeenCalledWith({}, "org-email-rota");
    const { data } = (await r.json()) as { data: { connected: boolean } };
    expect(data.connected).toBe(false);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.archived",
        resourceId: "sess-1",
        metadata: { canal: "email", email_address: "caixa@empresa.com" },
      }),
    );
  });

  it("sem caixa ativa responde 404", async () => {
    h.desconectar.mockResolvedValue({ ok: false, reason: "email_not_connected", status: 404 });
    const r = await DELETE(reqDelete());
    expect(r.status).toBe(404);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("exige admin", async () => {
    h.role.mockResolvedValue({
      ok: false,
      response: new NextResponse(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
    });
    const r = await DELETE(reqDelete());
    expect(r.status).toBe(403);
    expect(h.desconectar).not.toHaveBeenCalled();
  });
});
