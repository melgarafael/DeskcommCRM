import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  mfaEmDivida: vi.fn(async () => false),
  requireSupportWrite: vi.fn(),
  createAdminClient: vi.fn(() => ({})),
  audit: vi.fn(async () => undefined),
  basePublicaDaInstalacao: vi.fn(() => "https://crm.exemplo.com.br"),
  conectarManual: vi.fn(),
  conectarGerenciado: vi.fn(),
  reconectar: vi.fn(),
  desconectar: vi.fn(),
  estadoDasConexoes: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: h.mfaEmDivida }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.requireSupportWrite }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.createAdminClient }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/webhooks/url-publica", () => ({ basePublicaDaInstalacao: h.basePublicaDaInstalacao }));
vi.mock("@/lib/channels/whatsapp-qr", () => ({
  conectarManual: h.conectarManual,
  conectarGerenciado: h.conectarGerenciado,
  reconectar: h.reconectar,
  desconectar: h.desconectar,
  estadoDasConexoes: h.estadoDasConexoes,
}));

import { GET, POST } from "./route";

const ORG_ID = "cccccccc-0000-4000-8000-000000000001";
const USER_ID = "cccccccc-0000-4000-8000-0000000000ee";
const SESSION_ID = "dddddddd-0000-4000-8000-000000000001";
const url = "http://localhost/api/v1/channels/whatsapp-qr";

const authzOk = {
  ok: true,
  user: { id: USER_ID },
  org: { orgId: ORG_ID, role: "admin" },
};

function post(body: unknown): Promise<Response> {
  return POST(new NextRequest(url, { method: "POST", body: JSON.stringify(body) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireSupportWrite.mockResolvedValue(null);
  h.requireRole.mockResolvedValue(authzOk);
  h.mfaEmDivida.mockResolvedValue(false);
  h.basePublicaDaInstalacao.mockReturnValue("https://crm.exemplo.com.br");
  h.estadoDasConexoes.mockResolvedValue({
    label: "WhatsApp por QR",
    modes: { managed: false, manual: true },
    connections: [
      {
        id: SESSION_ID,
        display_name: "WhatsApp da loja",
        phone_number: "+5511999999999",
        status: "WORKING",
        webhook_url: "https://crm.exemplo.com.br/api/v1/webhooks/channel/abc",
        created_at: "2026-12-29T12:00:00.000Z",
      },
    ],
  });
  h.conectarManual.mockResolvedValue({
    ok: true,
    channelSessionId: SESSION_ID,
    displayName: "WhatsApp da loja",
    webhookUrl: "https://crm.exemplo.com.br/api/v1/webhooks/channel/abc",
    instanceId: "inst-1",
  });
  h.conectarGerenciado.mockResolvedValue({
    ok: true,
    channelSessionId: SESSION_ID,
    displayName: "WhatsApp da loja",
    webhookUrl: "https://crm.exemplo.com.br/api/v1/webhooks/channel/abc",
    instanceId: "inst-2",
  });
  h.reconectar.mockResolvedValue({ ok: true, status: "STARTING" });
  h.desconectar.mockResolvedValue({ ok: true, webhook: "removido" });
});

describe("GET /api/v1/channels/whatsapp-qr", () => {
  it("devolve label, modes e conexões sem token nem base URL", async () => {
    const res = await GET(new NextRequest(url));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { label: string; modes: { managed: boolean; manual: boolean }; connections: Array<Record<string, unknown>> };
    };
    expect(h.estadoDasConexoes).toHaveBeenCalledWith({}, ORG_ID);
    expect(body.data.label).toBe("WhatsApp por QR");
    expect(body.data.modes).toEqual({ managed: false, manual: true });
    expect(body.data.connections).toHaveLength(1);
    expect(body.data.connections[0]).not.toHaveProperty("token");
    expect(body.data.connections[0]).not.toHaveProperty("base_url");
  });

  it("propaga a recusa do RBAC sem consultar o módulo", async () => {
    h.requireRole.mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Sem permissão", 403),
    });
    const res = await GET(new NextRequest(url));
    expect(res.status).toBe(403);
    expect(h.estadoDasConexoes).not.toHaveBeenCalled();
  });

  it("listagem de metadados não consulta MFA (paridade com GET channel-sessions)", async () => {
    const res = await GET(new NextRequest(url));
    expect(res.status).toBe(200);
    expect(h.estadoDasConexoes).toHaveBeenCalledTimes(1);
    expect(h.mfaEmDivida).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/channels/whatsapp-qr", () => {
  it("conectar_manual chama o módulo com a org da sessão e não devolve o token", async () => {
    const res = await post({
      acao: "conectar_manual",
      base_url: "https://wa.exemplo.com",
      token: "token-super-secreto",
      display_name: "WhatsApp da loja",
    });
    expect(res.status).toBe(200);
    const texto = await res.text();
    expect(texto).not.toContain("token-super-secreto");

    expect(h.conectarManual).toHaveBeenCalledTimes(1);
    const [admin, input] = h.conectarManual.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(admin).toEqual({});
    expect(input).toMatchObject({
      organizationId: ORG_ID,
      baseUrl: "https://wa.exemplo.com",
      token: "token-super-secreto",
      webhookUrlBase: "https://crm.exemplo.com.br",
      displayName: "WhatsApp da loja",
      userId: USER_ID,
    });
    expect(typeof input.requestId).toBe("string");

    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.connected",
        actorUserId: USER_ID,
        organizationId: ORG_ID,
        resourceType: "channel_session",
        resourceId: SESSION_ID,
        metadata: expect.objectContaining({
          canal: "whatsapp_qr",
          modo: "manual",
          instance_id: "inst-1",
          base_url_host: "wa.exemplo.com",
        }),
      }),
    );
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("token-super-secreto");
  });

  it("ignora organization_id vindo do corpo e usa a org da sessão", async () => {
    const outraOrg = "eeeeeeee-0000-4000-8000-000000000099";
    const res = await post({
      acao: "conectar_manual",
      base_url: "https://wa.exemplo.com",
      token: "12345678",
      organization_id: outraOrg,
    });
    expect(res.status).toBe(200);
    const [, input] = h.conectarManual.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(input.organizationId).toBe(ORG_ID);
    expect(input.organizationId).not.toBe(outraOrg);
    expect(input).not.toHaveProperty("organization_id");
  });

  it("conectar_gerenciado chama o módulo com a org da sessão", async () => {
    const res = await post({ acao: "conectar_gerenciado", display_name: "Novo" });
    expect(res.status).toBe(200);
    const [, input] = h.conectarGerenciado.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(input).toMatchObject({
      organizationId: ORG_ID,
      webhookUrlBase: "https://crm.exemplo.com.br",
      displayName: "Novo",
      userId: USER_ID,
    });
    expect(h.conectarManual).not.toHaveBeenCalled();
  });

  it("recusa do guard de suporte devolve a resposta e não chama o módulo", async () => {
    const negado = fail("forbidden", "Somente leitura", 403);
    h.requireSupportWrite.mockResolvedValue(negado);
    const res = await post({
      acao: "conectar_manual",
      base_url: "https://wa.exemplo.com",
      token: "12345678",
    });
    expect(res).toBe(negado);
    expect(h.requireRole).not.toHaveBeenCalled();
    expect(h.conectarManual).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("propaga a recusa do RBAC sem chamar o módulo", async () => {
    h.requireRole.mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Sem permissão", 403),
    });
    const res = await post({ acao: "conectar_gerenciado" });
    expect(res.status).toBe(403);
    expect(h.conectarGerenciado).not.toHaveBeenCalled();
  });

  it("MFA em dívida → 403 mfa_required sem chamar o módulo", async () => {
    h.mfaEmDivida.mockResolvedValue(true);
    for (const body of [
      { acao: "conectar_gerenciado" },
      { acao: "conectar_manual", base_url: "https://wa.exemplo.com", token: "token-secreto" },
      { acao: "reconectar", session_id: SESSION_ID },
      { acao: "desconectar", session_id: SESSION_ID },
    ]) {
      const res = await post(body);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("mfa_required");
    }
    expect(h.conectarManual).not.toHaveBeenCalled();
    expect(h.conectarGerenciado).not.toHaveBeenCalled();
    expect(h.reconectar).not.toHaveBeenCalled();
    expect(h.desconectar).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["base_url ftp", { acao: "conectar_manual", base_url: "ftp://wa.exemplo.com", token: "12345678" }],
    ["token curto", { acao: "conectar_manual", base_url: "https://wa.exemplo.com", token: "123" }],
    ["session_id não uuid em reconectar", { acao: "reconectar", session_id: "nao-e-uuid" }],
    ["session_id não uuid em desconectar", { acao: "desconectar", session_id: "nao-e-uuid" }],
    ["ação desconhecida", { acao: "inventada" }],
  ])("corpo inválido (%s) → 422", async (_nome, body) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("invalid_request");
    expect(h.conectarManual).not.toHaveBeenCalled();
    expect(h.reconectar).not.toHaveBeenCalled();
    expect(h.desconectar).not.toHaveBeenCalled();
  });

  it("conflito do módulo vira fail conflict 409", async () => {
    h.conectarManual.mockResolvedValue({
      ok: false,
      status: 409,
      code: "conflict",
      message: "Já existe uma conexão ativa para esta instância.",
    });
    const res = await post({
      acao: "conectar_manual",
      base_url: "https://wa.exemplo.com",
      token: "12345678",
    });
    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("conflict");
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("conflito do módulo em conectar_gerenciado também vira 409", async () => {
    h.conectarGerenciado.mockResolvedValue({
      ok: false,
      status: 409,
      code: "conflict",
      message: "Já existe uma conexão ativa.",
    });
    const res = await post({ acao: "conectar_gerenciado" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("conflict");
  });

  it("falha do módulo propaga status e motivo", async () => {
    h.conectarManual.mockResolvedValue({
      ok: false,
      status: 502,
      code: "upstream_unavailable",
      message: "Não foi possível falar com o servidor de WhatsApp.",
    });
    const res = await post({
      acao: "conectar_manual",
      base_url: "https://wa.exemplo.com",
      token: "12345678",
    });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("upstream_unavailable");
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("reconectar chama o módulo com org da sessão, audita e devolve 200", async () => {
    const res = await post({ acao: "reconectar", session_id: SESSION_ID });
    expect(res.status).toBe(200);
    expect(h.reconectar).toHaveBeenCalledWith({}, { organizationId: ORG_ID, channelSessionId: SESSION_ID });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.reconnected",
        actorUserId: USER_ID,
        organizationId: ORG_ID,
        resourceType: "channel_session",
        resourceId: SESSION_ID,
      }),
    );
  });

  it("reconectar devolve 404 do módulo", async () => {
    h.reconectar.mockResolvedValue({
      ok: false,
      status: 404,
      code: "not_found",
      message: "Conexão não encontrada.",
    });
    const res = await post({ acao: "reconectar", session_id: SESSION_ID });
    expect(res.status).toBe(404);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("desconectar chama o módulo com org da sessão, audita channel.archived e devolve 200", async () => {
    const res = await post({ acao: "desconectar", session_id: SESSION_ID });
    expect(res.status).toBe(200);
    expect(h.desconectar).toHaveBeenCalledWith(
      {},
      { organizationId: ORG_ID, channelSessionId: SESSION_ID, userId: USER_ID, requestId: expect.any(String) },
    );
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.archived",
        actorUserId: USER_ID,
        organizationId: ORG_ID,
        resourceType: "channel_session",
        resourceId: SESSION_ID,
        metadata: { canal: "whatsapp_qr", webhook: "removido" },
      }),
    );
    const body = (await res.json()) as { data: { disconnected: boolean; webhook: string } };
    expect(body.data).toEqual({ disconnected: true, webhook: "removido" });
  });

  it("desconectar propaga 404 do módulo", async () => {
    h.desconectar.mockResolvedValue({
      ok: false,
      status: 404,
      code: "not_found",
      message: "Conexão não encontrada.",
    });
    const res = await post({ acao: "desconectar", session_id: SESSION_ID });
    expect(res.status).toBe(404);
    expect(h.audit).not.toHaveBeenCalled();
  });
});
