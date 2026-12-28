/**
 * O limite de falhas do segundo fator vale nas DUAS actions que conferem o
 * código — `verifyMfa` (tela de login) e `updatePassword` (troca de senha numa
 * conta com verificação em duas etapas) — e as duas dividem o mesmo balde por
 * usuário.
 *
 * O limitador é o de verdade (contador em memória do processo, sem Upstash). O
 * que se dubla é só o Supabase (o código é sempre recusado, salvo onde o caso
 * diz outra coisa) e o que está em volta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const INVALIDO = { message: "Invalid TOTP code entered", status: 422 };
const estado = { verificacoes: 0, resposta: INVALIDO as { message: string; status: number } | null };
const auditoria: { action: string; metadata?: unknown }[] = [];

vi.mock("server-only", () => ({}));

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (k: string) => (k === "x-forwarded-for" ? "198.51.100.7" : null),
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("redirect");
  },
}));

vi.mock("@/lib/audit", () => ({ audit: async (e: (typeof auditoria)[number]) => void auditoria.push(e) }));
vi.mock("@/lib/auth/dispositivo-confiavel", () => ({
  confiarNesteDispositivo: async () => {},
  DIAS_DE_CONFIANCA: 30,
}));

let usuario = "";

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: usuario } }, error: null }),
      updateUser: async () => ({ error: null }),
      signOut: async () => ({ error: null }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: "aal1", nextLevel: "aal2" },
        }),
        listFactors: async () => ({
          data: { totp: [{ id: "fator-1", status: "verified" }] },
        }),
        challenge: async () => ({ data: { id: "desafio-1" }, error: null }),
        verify: async () => {
          estado.verificacoes += 1;
          return { error: estado.resposta };
        },
      },
    },
  }),
}));

const SENHA = { password: "Nova-senha-1", password_confirm: "Nova-senha-1", mfa_code: "000000" };

describe("o limite de falhas do segundo fator", () => {
  beforeEach(() => {
    vi.resetModules();
    estado.verificacoes = 0;
    estado.resposta = INVALIDO;
    auditoria.length = 0;
    usuario = crypto.randomUUID();
  });

  it("verifyMfa avisa o bloqueio na terceira falha e barra a quarta sem conferir o código", async () => {
    const { verifyMfa } = await import("./verifyMfa");
    const respostas = [];
    for (let i = 0; i < 4; i++) respostas.push(await verifyMfa("000000"));

    const travado = { ok: false, error: "mfa_locked", retry_in_seconds: 60 };
    const invalido = { ok: false, error: "mfa_invalid" };
    expect(respostas).toEqual([invalido, invalido, travado, travado]);
    expect(estado.verificacoes).toBe(3);
    expect(auditoria.map((e) => [e.action, e.metadata])).toEqual([
      ["auth.mfa_failed", { locked: false, attempts: 1 }],
      ["auth.mfa_failed", { locked: false, attempts: 2 }],
      ["auth.mfa_failed", { locked: true, attempts: 3 }],
    ]);
  });

  it("pedidos simultâneos conferem no máximo três códigos", async () => {
    const { verifyMfa } = await import("./verifyMfa");
    await Promise.all(Array.from({ length: 10 }, () => verifyMfa("000000")));
    expect(estado.verificacoes).toBe(3);
  });

  it("a falha de uma conta não bloqueia a seguinte no mesmo navegador", async () => {
    const { verifyMfa } = await import("./verifyMfa");
    for (let i = 0; i < 3; i++) await verifyMfa("000000");
    usuario = crypto.randomUUID();
    expect((await verifyMfa("000000")).error).toBe("mfa_invalid");
  });

  it("código certo não gasta a conta de tentativas", async () => {
    const { verifyMfa } = await import("./verifyMfa");
    estado.resposta = null;
    for (let i = 0; i < 6; i++) await expect(verifyMfa("000000")).rejects.toThrow("redirect");
    expect(estado.verificacoes).toBe(6);
  });

  it("o limite do serviço de login (429) chega à tela como bloqueio, nas duas telas", async () => {
    const { verifyMfa } = await import("./verifyMfa");
    const { updatePassword } = await import("./updatePassword");
    estado.resposta = { message: "Muitas tentativas.", status: 429 };
    expect(await verifyMfa("000000")).toEqual({ ok: false, error: "mfa_locked", retry_in_seconds: 60 });
    expect((await updatePassword(SENHA)).error).toBe("mfa_locked");
  });

  it("updatePassword barra a quarta tentativa sem chegar a conferir o código", async () => {
    const { updatePassword } = await import("./updatePassword");
    const respostas = [];
    for (let i = 0; i < 4; i++) respostas.push((await updatePassword(SENHA)).error);

    expect(respostas).toEqual(["mfa_invalid", "mfa_invalid", "mfa_invalid", "mfa_locked"]);
    expect(estado.verificacoes).toBe(3);
  });

  it("as duas telas contam no mesmo balde do usuário", async () => {
    const { verifyMfa } = await import("./verifyMfa");
    const { updatePassword } = await import("./updatePassword");
    for (let i = 0; i < 3; i++) await verifyMfa("000000");

    expect((await updatePassword(SENHA)).error).toBe("mfa_locked");
    expect(estado.verificacoes).toBe(3);
  });
});
