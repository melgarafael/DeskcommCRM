import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({
  falhas: new Map<string, number>(),
  trancadas: new Set<string>(),
  fora: false,
}));

const hash = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

vi.mock("next/headers", () => ({ headers: vi.fn(async () => ({ get: () => null })) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (_nome: string, a: { p_email: string }) => {
      if (banco.fora) return { data: null, error: { message: "fora do ar" } };
      const h = hash(a.p_email);
      if (banco.trancadas.has(h)) return { data: false, error: null };
      const n = (banco.falhas.get(h) ?? 0) + 1;
      banco.falhas.set(h, n);
      if (n >= 20) banco.trancadas.add(h);
      return { data: n >= 20, error: null };
    },
    from: () => ({
      select: () => ({
        in: (_c: string, hashes: string[]) => ({
          not: async () =>
            banco.fora
              ? { data: null, error: { message: "fora do ar" } }
              : { data: hashes.filter((h) => banco.trancadas.has(h)).map((email_hash) => ({ email_hash })), error: null },
        }),
      }),
      delete: () => ({
        eq: async (_c: string, h: string) => {
          if (banco.fora) return { error: { message: "fora do ar" } };
          banco.trancadas.delete(h);
          banco.falhas.delete(h);
          return { error: null };
        },
      }),
    }),
  }),
}));

const reiniciarOApp = async () => {
  vi.resetModules();
  return import("./rate-limit");
};

beforeEach(() => {
  banco.falhas.clear();
  banco.trancadas.clear();
  banco.fora = false;
});

describe("trava longa da conta (#4743)", () => {
  it("a 20ª falha tranca sem prazo, e a trava sobrevive a reinício do app", async () => {
    let app = await reiniciarOApp();
    for (let i = 0; i < 19; i++) expect((await app.registrarFalhaNaRegua("dona@a.test"))?.segundos).not.toBeNull();
    expect(await app.registrarFalhaNaRegua("dona@a.test")).toEqual(app.DEGRAU_LONGO);

    app = await reiniciarOApp();
    expect(await app.bloqueioProgressivoDeConta("dona@a.test")).toEqual({
      bloqueado: true,
      trancada: true,
      degrau: 3,
      acao: "auth.login_bloqueio_ate_redefinir",
      restanteSec: null,
    });
  });

  it("a contagem também sobrevive: 10 falhas, reinício, mais 10", async () => {
    let app = await reiniciarOApp();
    for (let i = 0; i < 10; i++) await app.registrarFalhaNaRegua("dona@a.test");
    app = await reiniciarOApp();
    for (let i = 0; i < 10; i++) await app.registrarFalhaNaRegua("dona@a.test");
    expect((await app.bloqueioProgressivoDeConta("dona@a.test")).trancada).toBe(true);
  });

  it("liberar tira a trava e todos os castigos, e só daquela conta", async () => {
    const app = await reiniciarOApp();
    for (const e of ["dona@a.test", "outra@a.test"]) {
      for (let i = 0; i < 20; i++) await app.registrarFalhaDeLogin(e, app.AUTH_LIMITS.login);
    }
    expect(await app.liberarBloqueioProgressivo("Dona@A.test ")).toBe(true);
    expect((await app.bloqueioProgressivoDeConta("dona@a.test")).bloqueado).toBe(false);
    expect(await app.contaBloqueadaPorFalhas("dona@a.test", app.AUTH_LIMITS.login)).toBe(false);
    expect((await app.bloqueioProgressivoDeConta("outra@a.test")).trancada).toBe(true);
  });

  it("banco fora não tranca ninguém, e liberar diz que não confirmou", async () => {
    const app = await reiniciarOApp();
    for (let i = 0; i < 20; i++) await app.registrarFalhaNaRegua("dona@a.test");
    banco.fora = true;
    const agora = await app.bloqueioProgressivoDeConta("dona@a.test");
    expect(agora).toMatchObject({ bloqueado: true, trancada: false, degrau: 2 });
    expect(await app.liberarBloqueioProgressivo("dona@a.test")).toBe(false);
  });
});
