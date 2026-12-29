/** Reenviar o acesso: quem pode, para quem, e quando o link pode sair da instalação. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A guarda de escrita NÃO é mockada: trocar `requirePlatformAdminEscrita` por outra reprova aqui.
const g = vi.hoisted(() => ({ escopo: "full" as string | null, vez: true }));
vi.mock("next/navigation", () => ({ redirect: (d: string) => { throw new Error(`redirect:${d}`); } }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDividaEstrita: async () => false }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } } }),
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1" } }) },
    },
    from: () => {
      const c: Record<string, unknown> = {};
      c.select = c.eq = c.is = () => c;
      c.maybeSingle = async () => ({ data: g.escopo && { user_id: "1", scope: g.escopo, mfa_required: false, revoked_at: null }, error: null });
      return c;
    },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/link-de-criar-senha", () => ({ enviarLinkDeCriarSenha: vi.fn(async () => true) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: g.vez })) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { audit } from "@/lib/audit";
import { enviarLinkDeCriarSenha } from "@/lib/auth/link-de-criar-senha";
import { donoDoPrimeiroAcesso } from "@/lib/auth/primeiro-acesso";
import { createAdminClient } from "@/lib/supabase/admin";

import { POST } from "./route";

const ORG = "22222222-2222-4222-8222-222222222222";
const ALVO = "33333333-3333-4333-8333-333333333333";

function cenario(o: { pendente?: boolean; membro?: boolean; daPlataforma?: boolean; erroNasGuardas?: boolean } = {}) {
  const resetar = vi.fn(async () => ({ error: null }));
  const linhas: Record<string, unknown> = {
    user_organizations: o.membro === false ? null : { user_id: ALVO },
    platform_admins: o.daPlataforma ? { user_id: ALVO } : null,
    organizations: { locale: "es", timezone: "America/Mexico_City" },
    cobranca_assinaturas: { estado: "trial", trial_ate: "2027-01-08T00:00:00Z" },
  };
  vi.mocked(createAdminClient).mockReturnValue({
    from: (tabela: string) => {
      const c: Record<string, unknown> = {};
      c.select = c.eq = c.is = () => c;
      c.maybeSingle = async () =>
        o.erroNasGuardas && tabela === "platform_admins" ? { data: null, error: { message: "x" } } : { data: linhas[tabela], error: null };
      return c;
    },
    auth: {
      resetPasswordForEmail: resetar,
      admin: { getUserById: async () => ({ data: { user: { id: ALVO, email: "ana@exemplo.com", app_metadata: { senha_pendente: o.pendente ?? true } } } }) },
    },
  } as never);
  return resetar;
}
const pedir = async (via: unknown) => {
  const r = await POST(new NextRequest("http://x/y", { method: "POST", body: JSON.stringify({ via }) }), { params: Promise.resolve({ id: ORG, userId: ALVO }) });
  return { status: r.status, corpo: (await r.json()) as { data?: { access_link: string | null }; error?: { code: string } } };
};

beforeEach(() => {
  vi.clearAllMocks();
  g.escopo = "full";
  g.vez = true;
});

describe("reenviar o acesso", () => {
  it("nunca criou a senha: o e-mail leva o link que dura, no idioma da empresa", async () => {
    const resetar = cenario();
    expect((await pedir("email")).status).toBe(200);
    expect(enviarLinkDeCriarSenha).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ email: "ana@exemplo.com", idioma: "es" }));
    expect(resetar).not.toHaveBeenCalled();
  });

  it("nunca criou a senha: o link copiado é o do primeiro acesso DESTA pessoa, e a auditoria não o guarda", async () => {
    cenario();
    const r = await pedir("link");
    const token = new URL(r.corpo.data!.access_link!).searchParams.get("token_hash");
    expect(donoDoPrimeiroAcesso(token)).toBe(ALVO);
    expect(enviarLinkDeCriarSenha).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "member.access_link_sent", metadata: { via: "link", senha_pendente: true } }));
    expect(JSON.stringify(vi.mocked(audit).mock.calls)).not.toContain(token!);
  });

  it("⭐ quem já tem senha: link nunca sai (seria entrar no lugar da pessoa); a redefinição vai ao e-mail dela", async () => {
    const resetar = cenario({ pendente: false });
    const r = await pedir("link");
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.corpo)).not.toContain("token_hash");
    expect(audit).not.toHaveBeenCalled();
    expect((await pedir("email")).status).toBe(200);
    expect(resetar).toHaveBeenCalledWith("ana@exemplo.com", { redirectTo: expect.stringMatching(/\/auth\/confirm\?type=recovery$/) });
  });

  it.each([
    ["quem não é da empresa", { membro: false }, 404],
    ["administrador da plataforma", { daPlataforma: true }, 403],
    ["guarda que não pôde ser lida", { erroNasGuardas: true }, 500],
  ])("⭐ %s: nada sai", async (_nome, o, status) => {
    const resetar = cenario(o);
    for (const via of ["email", "link"]) expect((await pedir(via)).status).toBe(status);
    expect(enviarLinkDeCriarSenha).not.toHaveBeenCalled();
    expect(resetar).not.toHaveBeenCalled();
  });

  it("⭐ admin da plataforma só de leitura não reenvia", async () => {
    cenario();
    g.escopo = "read_only";
    expect((await pedir("link")).status).toBe(403);
  });

  it("corpo inválido é 400 e e-mail demais é 429", async () => {
    cenario();
    expect((await pedir("sms")).status).toBe(400);
    g.vez = false;
    expect((await pedir("email")).status).toBe(429);
    expect(enviarLinkDeCriarSenha).not.toHaveBeenCalled();
  });
});
