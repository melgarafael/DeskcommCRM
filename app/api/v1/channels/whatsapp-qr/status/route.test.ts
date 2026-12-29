import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  mfaEmDivida: vi.fn(async () => false),
  createAdminClient: vi.fn(() => ({})),
  statusVivo: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: h.mfaEmDivida }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.createAdminClient }));
vi.mock("@/lib/channels/whatsapp-qr", () => ({ statusVivo: h.statusVivo }));

import { GET } from "./route";

const ORG_ID = "cccccccc-0000-4000-8000-000000000001";
const USER_ID = "cccccccc-0000-4000-8000-0000000000ee";
const SESSION_ID = "dddddddd-0000-4000-8000-000000000001";
const base = "http://localhost/api/v1/channels/whatsapp-qr/status";

const authzOk = {
  ok: true,
  user: { id: USER_ID },
  org: { orgId: ORG_ID, role: "admin" },
};

const estadoNormalizado = {
  session_id: SESSION_ID,
  display_name: "WhatsApp da loja",
  phone_number: "+5511999999999",
  connected: true,
  logged_in: true,
  qr_code: null,
  jid: "5511999999999@s.whatsapp.net",
  status: "WORKING",
  reachable: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.requireRole.mockResolvedValue(authzOk);
  h.mfaEmDivida.mockResolvedValue(false);
  h.statusVivo.mockResolvedValue({ ok: true, estado: estadoNormalizado });
});

describe("GET /api/v1/channels/whatsapp-qr/status", () => {
  it("sem session_id → 422", async () => {
    const res = await GET(new NextRequest(base));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
    expect(h.statusVivo).not.toHaveBeenCalled();
  });

  it("session_id com uuid inválido → 422", async () => {
    const res = await GET(new NextRequest(`${base}?session_id=nao-e-uuid`));
    expect(res.status).toBe(422);
    expect(h.statusVivo).not.toHaveBeenCalled();
  });

  it("chama statusVivo com org da sessão e devolve apenas os campos normalizados", async () => {
    const res = await GET(new NextRequest(`${base}?session_id=${SESSION_ID}`));
    expect(res.status).toBe(200);
    expect(h.statusVivo).toHaveBeenCalledWith(
      {},
      { organizationId: ORG_ID, channelSessionId: SESSION_ID },
    );
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toEqual(estadoNormalizado);
    expect(Object.keys(body.data).sort()).toEqual(
      [
        "session_id",
        "display_name",
        "phone_number",
        "connected",
        "logged_in",
        "qr_code",
        "jid",
        "status",
        "reachable",
      ].sort(),
    );
    expect(body.data).not.toHaveProperty("token");
    expect(body.data).not.toHaveProperty("base_url");
    expect(Object.keys(body.data).some((k) => k.includes("encrypted"))).toBe(false);
  });

  it("propaga falha do módulo (404)", async () => {
    h.statusVivo.mockResolvedValue({
      ok: false,
      status: 404,
      code: "not_found",
      message: "Conexão não encontrada.",
    });
    const res = await GET(new NextRequest(`${base}?session_id=${SESSION_ID}`));
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });

  it("propaga recusa do RBAC sem consultar o módulo", async () => {
    h.requireRole.mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Sem permissão", 403),
    });
    const res = await GET(new NextRequest(`${base}?session_id=${SESSION_ID}`));
    expect(res.status).toBe(403);
    expect(h.statusVivo).not.toHaveBeenCalled();
  });

  it("MFA em dívida → 403 mfa_required sem consultar o módulo", async () => {
    h.mfaEmDivida.mockResolvedValueOnce(true);
    const res = await GET(new NextRequest(`${base}?session_id=${SESSION_ID}`));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("mfa_required");
    expect(h.statusVivo).not.toHaveBeenCalled();
  });
});
