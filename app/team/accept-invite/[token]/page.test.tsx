import { beforeEach, describe, expect, it, vi } from "vitest";

const redirect = vi.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});
const linha = { data: null as { id: string } | null };

vi.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));
vi.mock("@/lib/auth/rate-limit", () => ({ authRateLimited: async () => false, AUTH_LIMITS: { invite_accept: {} } }));
vi.mock("@/lib/auth/invite-token", () => ({
  verifyInviteToken: () => ({ invite_id: "i1", organization_id: "o1", email: "ana@x.com", role: "manager", exp: 0 }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1", email: "Ana@x.com" } } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => {
  const consulta: Record<string, unknown> = {};
  for (const m of ["from", "select", "eq", "not"]) consulta[m] = () => consulta;
  consulta.maybeSingle = async () => linha;
  return { createAdminClient: () => consulta };
});
vi.mock("@/lib/i18n/idiomaAnonimo", () => ({ idiomaDoVisitante: async () => "pt-BR" }));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ IdiomaProvider: ({ children }: { children: unknown }) => children }));
vi.mock("./AcceptInviteForm", () => ({ AcceptInviteForm: () => null }));

import AcceptInvitePage from "./page";

const abrir = () => AcceptInvitePage({ params: Promise.resolve({ token: "t" }) });

describe("tela de aceite", () => {
  beforeEach(() => {
    redirect.mockClear();
  });

  it("convite já aceito por quem está logado vai direto para /app", async () => {
    linha.data = { id: "i1" };
    await expect(abrir()).rejects.toThrow("REDIRECT:/app");
  });

  it("convite ainda não aceito mostra o botão de aceite", async () => {
    linha.data = null;
    await expect(abrir()).resolves.toBeTruthy();
    expect(redirect).not.toHaveBeenCalled();
  });
});
