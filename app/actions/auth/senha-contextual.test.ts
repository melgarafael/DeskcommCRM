/**
 * Issue #6142 — as três actions que aceitam senha escolhida (`signUp`,
 * `updatePassword` e `trocarSenhaProvisoria`) recusam no servidor a senha que
 * contém o nome da marca resolvida (`marcaDaSaida`) ou a parte local do e-mail
 * (>= 4 caracteres), devolvem mensagem via `traduzir()`, e aceitam senha boa.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { signInviteToken } from "@/lib/auth/invite-token";
import { MENSAGEM_DA_SENHA_CONTEXTUAL } from "@/lib/auth/senha-contextual";
import { traduzir } from "@/lib/i18n/dicionario";

const h = vi.hoisted(() => ({
  marcaDaSaida: vi.fn(),
  signUp: vi.fn(),
  getUser: vi.fn(),
  updateUser: vi.fn(),
  getAal: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
  loadAuthUser: vi.fn(),
  audit: vi.fn(async () => undefined),
  invalidar: vi.fn(),
  redirect: vi.fn(),
  headers: new Headers({ "x-forwarded-for": "198.51.100.42", "x-request-id": "req-6142" }),
}));

vi.mock("next/headers", () => ({ headers: vi.fn(async () => h.headers) }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: h.marcaDaSaida }));
vi.mock("@/lib/auth/politica-de-cadastro", () => ({ modoDeCadastro: vi.fn(async () => "aberto") }));
vi.mock("@/lib/auth/rate-limit", () => ({
  AUTH_LIMITS: { signup: { limit: 10, windowSeconds: 60 } },
  authRateLimited: vi.fn(async () => false),
  bloqueioProgressivoDeConta: vi.fn(async () => ({ bloqueado: false, degrau: 0 })),
  liberarBloqueioProgressivo: vi.fn(async () => undefined),
  reservarTentativaDeMfa: vi.fn(async () => 1),
  devolverTentativaDeMfa: vi.fn(async () => undefined),
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => false) }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: h.loadAuthUser }));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarUsuario: h.invalidar }));
vi.mock("@/lib/audit", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  audit: h.audit,
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      signUp: h.signUp,
      getUser: h.getUser,
      updateUser: h.updateUser,
      mfa: { getAuthenticatorAssuranceLevel: h.getAal },
      signOut: h.signOut,
    },
    from: () => {
      const chain: Record<string, unknown> = {
        then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
      };
      for (const m of ["select", "eq", "in"]) chain[m] = () => chain;
      return chain;
    },
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: () => {
      const chain: Record<string, unknown> = {
        then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve),
      };
      for (const m of ["update", "in", "eq"]) chain[m] = () => chain;
      return chain;
    },
  })),
}));

import { signUp } from "./signUp";
import { trocarSenhaProvisoria } from "./trocarSenhaProvisoria";
import { updatePassword } from "./updatePassword";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const SENHA_BOA = "V7k#pQ2$mZ9x";

beforeEach(() => {
  vi.clearAllMocks();
  h.headers = new Headers({ "x-forwarded-for": "198.51.100.42", "x-request-id": "req-6142" });
  h.marcaDaSaida.mockResolvedValue({ nome: "AcmeCRM" });
  h.signUp.mockResolvedValue({ data: { user: { id: USER_ID }, session: null }, error: null });
  h.getUser.mockResolvedValue({
    data: { user: { id: USER_ID, email: "teodoro.vasquez@empresa.test" } },
    error: null,
  });
  h.getAal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" } });
  h.updateUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  h.loadAuthUser.mockResolvedValue({
    id: USER_ID,
    email: "teodoro.vasquez@empresa.test",
    full_name: "Teodoro Vasquez",
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR",
    organizations: [
      {
        organization_id: ORG_ID,
        organization_name: "Empresa",
        role: "agent",
        org_status: "active",
        senha_provisoria: true,
      },
    ],
  });
});

describe("signUp — recusa senha com marca ou parte local do e-mail (#6142)", () => {
  it("recusa senha contendo o nome da marca da instalação com sufixo, sem chamar o GoTrue", async () => {
    const senha = "AcmeCRM#2026!";
    const res = await signUp({
      org_name: "Empresa Nova",
      email: "pessoa@empresa.test",
      password: senha,
      password_confirm: senha,
    });

    expect(res).toEqual({
      ok: false,
      error: "validation_error",
      details: { password: [MENSAGEM_DA_SENHA_CONTEXTUAL] },
    });
    expect(h.marcaDaSaida).toHaveBeenCalledWith(null);
    expect(h.signUp).not.toHaveBeenCalled();
  });

  it("em convite, consulta marcaDaSaida da organização e recusa senha com a marca própria", async () => {
    h.marcaDaSaida.mockResolvedValue({ nome: "ClinicaLuz" });
    const token = signInviteToken({
      invite_id: "33333333-3333-4333-8333-333333333333",
      email: "ana@clinica.test",
      organization_id: ORG_ID,
      role: "agent",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const senha = "ClinicaLuz!2026";
    const res = await signUp(
      { full_name: "Ana", email: "ana@clinica.test", password: senha, password_confirm: senha },
      token,
    );

    expect(res).toEqual({
      ok: false,
      error: "validation_error",
      details: { password: [MENSAGEM_DA_SENHA_CONTEXTUAL] },
    });
    expect(h.marcaDaSaida).toHaveBeenCalledWith(ORG_ID);
    expect(h.signUp).not.toHaveBeenCalled();
  });

  it("recusa senha contendo a parte local do e-mail (>= 4 chars) e traduz a mensagem para es", async () => {
    const senha = "Teodoro.Vasquez#2026";
    const res = await signUp(
      {
        org_name: "Empresa Nova",
        email: "teodoro.vasquez@empresa.test",
        password: senha,
        password_confirm: senha,
      },
      undefined,
      { idioma: "es" },
    );

    expect(res).toEqual({
      ok: false,
      error: "validation_error",
      details: { password: [traduzir(MENSAGEM_DA_SENHA_CONTEXTUAL, "es")] },
    });
    expect(h.signUp).not.toHaveBeenCalled();
  });

  it("aceita senha boa no cadastro (e parte local < 4 chars não dispara recusa)", async () => {
    const senha = "Ana!Seguro#9876";
    const res = await signUp({
      org_name: "Empresa Nova",
      email: "ana@empresa.test",
      password: senha,
      password_confirm: senha,
    });

    expect(res).toEqual({ ok: true, sessao_ativa: false });
    expect(h.signUp).toHaveBeenCalledTimes(1);
  });
});

describe("updatePassword — recusa senha com marca ou parte local do e-mail (#6142)", () => {
  it("recusa senha contendo a marca resolvida sem chamar updateUser", async () => {
    const senha = "AcmeCRM#2026!";
    const res = await updatePassword({ password: senha, password_confirm: senha });

    expect(res).toEqual({
      ok: false,
      error: "validation_error",
      details: { password: [MENSAGEM_DA_SENHA_CONTEXTUAL] },
    });
    expect(h.marcaDaSaida).toHaveBeenCalledWith(ORG_ID);
    expect(h.updateUser).not.toHaveBeenCalled();
  });

  it("recusa senha contendo a parte local do e-mail e traduz conforme o idioma da pessoa", async () => {
    h.loadAuthUser.mockResolvedValue({
      id: USER_ID,
      email: "teodoro.vasquez@empresa.test",
      idioma: "es",
      organizations: [{ organization_id: ORG_ID }],
    });
    const senha = "X9!teodoro.vasquez#1";
    const res = await updatePassword({ password: senha, password_confirm: senha });

    expect(res).toEqual({
      ok: false,
      error: "validation_error",
      details: { password: [traduzir(MENSAGEM_DA_SENHA_CONTEXTUAL, "es")] },
    });
    expect(h.updateUser).not.toHaveBeenCalled();
  });

  it("aceita senha boa na recuperação", async () => {
    await updatePassword({ password: SENHA_BOA, password_confirm: SENHA_BOA });

    expect(h.updateUser).toHaveBeenCalledWith({ password: SENHA_BOA });
    expect(h.redirect).toHaveBeenCalledWith("/login?reset=success");
  });
});

describe("trocarSenhaProvisoria — recusa senha com marca ou parte local do e-mail (#6142)", () => {
  it("recusa senha contendo a marca resolvida da organização sem chamar updateUser", async () => {
    h.marcaDaSaida.mockResolvedValue({ nome: "ClinicaLuz" });
    const senha = "ClinicaLuz#2026!";
    const res = await trocarSenhaProvisoria({ password: senha, password_confirm: senha });

    expect(res).toEqual({
      ok: false,
      error: "validation_error",
      details: { password: [MENSAGEM_DA_SENHA_CONTEXTUAL] },
    });
    expect(h.marcaDaSaida).toHaveBeenCalledWith(ORG_ID);
    expect(h.updateUser).not.toHaveBeenCalled();
  });

  it("recusa senha contendo a parte local do e-mail e traduz para o idioma da sessão", async () => {
    h.loadAuthUser.mockResolvedValue({
      id: USER_ID,
      email: "teodoro.vasquez@empresa.test",
      idioma: "es",
      organizations: [{ organization_id: ORG_ID, senha_provisoria: true }],
    });
    const senha = "Teodoro.Vasquez#2026";
    const res = await trocarSenhaProvisoria({ password: senha, password_confirm: senha });

    expect(res).toEqual({
      ok: false,
      error: "validation_error",
      details: { password: [traduzir(MENSAGEM_DA_SENHA_CONTEXTUAL, "es")] },
    });
    expect(h.updateUser).not.toHaveBeenCalled();
  });

  it("aceita senha boa na troca de senha provisória", async () => {
    await trocarSenhaProvisoria({ password: SENHA_BOA, password_confirm: SENHA_BOA });

    expect(h.updateUser).toHaveBeenCalledWith({ password: SENHA_BOA });
    expect(h.redirect).toHaveBeenCalledWith("/app");
  });
});
