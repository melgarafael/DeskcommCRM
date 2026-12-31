import { beforeEach, describe, expect, it, vi } from "vitest";

import { headers } from "next/headers";

const h = vi.hoisted(() => ({
  signIn: vi.fn(),
  ler: vi.fn(),
  conferir: vi.fn(),
  audit: vi.fn(async (_e: { action: string }) => undefined),
}));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { signInWithPassword: h.signIn, mfa: { listFactors: async () => ({ data: { totp: [] } }) } },
  }),
}));
vi.mock("@/lib/audit", async (orig) => ({ ...(await orig<Record<string, unknown>>()), audit: h.audit }));
vi.mock("@/lib/auth/conta-trancada", () => ({
  contaTrancada: async () => false,
  contarFalhaDaConta: async () => false,
  destrancarConta: async () => true,
}));
vi.mock("@/lib/auth/dispositivo-confiavel", () => ({ reconhecerDispositivoConfiavel: async () => false }));
vi.mock("@/lib/auth/dispositivo-conhecido", () => ({ reconhecerDispositivo: async () => undefined }));
vi.mock("@/lib/auth/captcha-do-login", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  lerCaptchaDoLogin: h.ler,
  conferirCaptcha: h.conferir,
}));

const CAPTCHA = { provedor: "turnstile", chavePublica: "1x00000000000000000000AA", segredo: "segredo-secreto" };
const DESAFIO = { provedor: "turnstile", chavePublica: "1x00000000000000000000AA" };
const SENHA = "senha-errada-123";

let vez = 0;
let ip: string | null = null;
async function entrar(email: string, token?: string) {
  const { signInWithPassword } = await import("./signInWithPassword");
  return signInWithPassword({ email, password: SENHA }, undefined, token);
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vez += 1;
  ip = `198.51.100.${vez}`;
  vi.mocked(headers).mockResolvedValue({ get: (k: string) => (k === "x-forwarded-for" ? ip : null) } as never);
  h.signIn.mockResolvedValue({ data: { user: null, session: null }, error: { message: "Invalid login credentials" } });
  h.ler.mockResolvedValue(CAPTCHA);
  h.conferir.mockResolvedValue(true);
});

describe("captcha depois de 3 senhas erradas", () => {
  it("desligado: a 4ª tentativa segue como sempre foi", async () => {
    h.ler.mockResolvedValue(null);
    for (let i = 0; i < 4; i++) {
      expect(await entrar("desligado@example.com")).toEqual({ ok: false, error: "invalid_credentials" });
    }
    expect(h.signIn).toHaveBeenCalledTimes(4);
  });

  it("na mesma conta: a 3ª falha já devolve o desafio e a 4ª sem token não chega ao provedor", async () => {
    const email = "conta@example.com";
    expect(await entrar(email)).toEqual({ ok: false, error: "invalid_credentials" });
    ip = "198.51.100.200";
    expect(await entrar(email)).toEqual({ ok: false, error: "invalid_credentials" });
    ip = "198.51.100.201";
    expect(await entrar(email)).toEqual({ ok: false, error: "invalid_credentials", captcha: DESAFIO });
    ip = "198.51.100.202";
    expect(await entrar(email)).toEqual({ ok: false, error: "captcha_exigido", captcha: DESAFIO });
    expect(h.signIn).toHaveBeenCalledTimes(3);
  });

  it("no mesmo IP: vale também para uma conta que nunca errou", async () => {
    for (const nome of ["a", "b", "c"]) await entrar(`${nome}${vez}@example.com`);
    expect((await entrar(`d${vez}@example.com`)).error).toBe("captcha_exigido");
    ip = "198.51.100.210";
    expect((await entrar(`d${vez}@example.com`)).error).toBe("invalid_credentials");
  });

  it("sem IP identificável, só a conta conta", async () => {
    ip = null;
    for (const nome of ["a", "b", "c", "d"]) {
      expect((await entrar(`${nome}${vez}@example.com`)).error).toBe("invalid_credentials");
    }
  });

  it("token recusado: não chega ao provedor, não conta como senha errada e fica na auditoria", async () => {
    const email = `recusado${vez}@example.com`;
    for (let i = 0; i < 3; i++) await entrar(email);
    h.conferir.mockResolvedValue(false);
    h.audit.mockClear();
    for (let i = 0; i < 3; i++) {
      expect(await entrar(email, "forjado")).toEqual({ ok: false, error: "captcha_recusado", captcha: DESAFIO });
    }
    expect(h.signIn).toHaveBeenCalledTimes(3);
    expect(h.audit.mock.calls.map(([e]) => e.action)).toEqual(Array(3).fill("auth.login_captcha_recusado"));
    h.conferir.mockResolvedValue(true);
    expect((await entrar(email, "bom")).error).toBe("invalid_credentials");
  });

  it("o segredo nunca vai para a tela", async () => {
    const email = `segredo${vez}@example.com`;
    const respostas = [];
    for (let i = 0; i < 4; i++) respostas.push(await entrar(email));
    expect(JSON.stringify(respostas)).not.toContain(CAPTCHA.segredo);
  });

  it("captcha ligado no próprio serviço de login não vira senha errada", async () => {
    h.signIn.mockResolvedValue({ data: { user: null }, error: { message: "captcha", code: "captcha_failed" } });
    for (let i = 0; i < 6; i++) {
      expect((await entrar(`servico${vez}@example.com`)).error).toBe("captcha_no_servico");
    }
  });
});
