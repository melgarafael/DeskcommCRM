import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ler: vi.fn(),
  escrever: vi.fn(),
  audit: vi.fn(async () => undefined),
  destrancar: vi.fn(async () => "destrancado" as string),
}));

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: h.ler,
  requirePlatformAdminEscrita: h.escrever,
  falhaDaEscritaDePlatformAdmin: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/conta-trancada", () => ({ contaTrancada: async (e: string) => e === "dona@a.test" }));
vi.mock("@/lib/auth/destrancar-login", () => ({ destrancarLogin: h.destrancar }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: id === "u1" ? { email: "dona@a.test" } : null } }),
      },
    },
  }),
}));

import { GET, POST } from "./route";

const req = new NextRequest("http://localhost/x");
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  h.ler.mockResolvedValue({ user: { id: "pa" } });
  h.escrever.mockResolvedValue({ user: { id: "pa" } });
});

describe("destrancar pelo painel da instalação", () => {
  it("diz se está trancada e destranca, com auditoria", async () => {
    expect((await (await GET(req, ctx("u1"))).json()).data.login_locked).toBe(true);
    expect((await POST(req, ctx("u1"))).status).toBe(200);
    expect(h.destrancar).toHaveBeenCalledWith("u1", "dona@a.test");
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "platform_admin.user_login_unlocked", actorUserId: "pa", resourceId: "u1" }),
    );
  });

  it("quem só lê o painel não destranca, e conta inexistente é 404", async () => {
    h.escrever.mockRejectedValueOnce(new Error("forbidden_scope"));
    expect((await POST(req, ctx("u1"))).status).toBe(403);
    expect((await POST(req, ctx("u2"))).status).toBe(404);
    expect(h.destrancar).not.toHaveBeenCalled();
  });
});
