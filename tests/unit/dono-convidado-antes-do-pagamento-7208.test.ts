/**
 * #7208 — o aceite do convite de uma empresa SUSPENSA, pelos três caminhos que chamam
 * `aplicarConvite`: o botão da tela, `/auth/confirm` (e-mail) e `/auth/callback` (Google).
 *
 * `aplicarConvite` é o de verdade; o dublê é o banco. Quem decide se a empresa suspensa aceita é
 * `fn_accept_team_invite` (tests/invariants/organizacoes-criacao-e-convite.test.ts); aqui se prova
 * o que cada caminho faz com o sim e com o não dela.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rpc: vi.fn(), setCookie: vi.fn(), provisionar: vi.fn(), linha: { revoked_at: null as string | null } }));

const USUARIO = { id: "11111111-1111-4111-8111-111111111111", email: "dono@example.com" };
const ORG = "33333333-3333-4333-8333-333333333333";

vi.mock("@/lib/env", async (original) => {
  const real = await original<{ env: Record<string, unknown> }>();
  return { env: { ...real.env, NEXT_PUBLIC_APP_URL: "http://localhost:3000" } };
});
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: h.setCookie, get: () => undefined, getAll: () => [] }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw new Error(`REDIRECT:${destino}`);
  },
}));
vi.mock("@/lib/supabase/cookie-secure", () => ({ cookieSecure: () => false }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      verifyOtp: async () => ({ data: { user: USUARIO }, error: null }),
      exchangeCodeForSession: async () => ({ data: { user: USUARIO, session: { access_token: "x" } }, error: null }),
      getUser: async () => ({ data: { user: USUARIO } }),
      mfa: { listFactors: async () => ({ data: { totp: [] } }) },
    },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: h.rpc,
    from: () => {
      const cadeia: Record<string, unknown> = {};
      for (const m of ["select", "update", "eq", "is"]) cadeia[m] = () => cadeia;
      cadeia.maybeSingle = async () => ({ data: h.linha, error: null });
      cadeia.then = (r: (v: unknown) => unknown) => r({ data: null, error: null });
      return cadeia;
    },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ permanentAccessError: () => false, readSupportContext: async () => null }));
vi.mock("@/lib/auth/rate-limit", () => ({
  bloqueioProgressivoDeConta: async () => ({ bloqueado: false }),
  registrarFalhaNaRegua: async () => undefined,
}));
vi.mock("@/lib/auth/convite-no-signup", () => ({
  decidirConviteDoSignup: () => ({ tipo: "convite", token: "tok", payload: PAYLOAD }),
}));
vi.mock("@/lib/auth/provision", () => ({ ensureTenantForUser: h.provisionar, vinculoAtivo: async () => null }));
vi.mock("@/lib/auth/politica-de-cadastro", () => ({ modoDeCadastro: async () => "aberto" }));
vi.mock("@/lib/auth/vinculo-revogado", () => ({ acessoFoiRevogado: async () => false }));
vi.mock("@/lib/auth/dispositivo-confiavel", () => ({ reconhecerDispositivoConfiavel: async () => false }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "Central de Teste" }) }));

import { acceptInviteAction } from "@/app/actions/team/acceptInvite";
import { GET as voltaDoGoogle } from "@/app/auth/callback/route";
import { POST as confirmarEmail } from "@/app/auth/confirm/route";
import { signInviteToken } from "@/lib/auth/invite-token";

const PAYLOAD = {
  invite_id: "22222222-2222-4222-8222-222222222222",
  email: USUARIO.email,
  organization_id: ORG,
  role: "admin" as const,
  exp: Math.floor(Date.now() / 1000) + 3600,
};

/** Para onde a resposta leva: `Location` ou o `location.replace` da ponte. */
async function destino(res: Response): Promise<string> {
  const location = res.headers.get("location");
  if (location) return new URL(location).pathname;
  return (await res.text()).match(/window\.location\.replace\("([^"]+)"\)/)![1]!;
}

const CAMINHOS = [
  ["o botão da tela", async () => {
    try {
      return await acceptInviteAction(signInviteToken(PAYLOAD));
    } catch (e) {
      return (e as Error).message.replace("REDIRECT:", "");
    }
  }],
  ["/auth/confirm", async () => destino(await confirmarEmail(new NextRequest("http://localhost:3000/auth/confirm", {
    method: "POST",
    body: new URLSearchParams("type=signup&token_hash=abc"),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  })))],
  ["/auth/callback", async () => destino(await voltaDoGoogle(new NextRequest("http://localhost:3000/auth/callback?code=abc")))],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  h.linha = { revoked_at: null };
});

describe.each(CAMINHOS)("aceite por %s", (nome, percorrer) => {
  const recusado = (motivo: string) =>
    nome === "o botão da tela" ? { ok: false, error: motivo } : "/team/accept-invite/tok";

  it("o banco aceitou o dono: entra em /app com a empresa dele ativa", async () => {
    h.rpc.mockResolvedValue({ data: { id: "m1", changed: true }, error: null });
    // De /app, a empresa suspensa segue a /account-suspended e dali a /cobranca/contratar
    // (app/account-suspended/page.test.tsx). O cookie é o que faz ser ESTA empresa.
    expect(await percorrer()).toBe("/app");
    expect(h.rpc).toHaveBeenCalledWith("fn_accept_team_invite", expect.objectContaining({ p_org: ORG, p_role: "admin", p_user: USUARIO.id }));
    expect(h.setCookie).toHaveBeenCalledWith("active_org", ORG, expect.anything());
    expect(h.provisionar).not.toHaveBeenCalled();
  });

  it("empresa suspensa: a recusa não abre empresa própria e chega à tela que diz o motivo", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "organization_suspended" } });
    expect(await percorrer()).toEqual(recusado("empresa_suspensa"));
    expect(h.setCookie).not.toHaveBeenCalled();
    expect(h.provisionar).not.toHaveBeenCalled();
  });

  it("convite revogado mantém o motivo de antes", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "invite_revoked" } });
    expect(await percorrer()).toEqual(recusado("invalid_or_expired"));
    expect(h.provisionar).not.toHaveBeenCalled();
  });
});
