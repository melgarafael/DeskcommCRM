import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  linhas: [] as { user_id: string; token_hash: string }[],
  falha: null as { message: string } | null,
  avisar: vi.fn(async () => "enviado"),
  audit: vi.fn(async () => undefined),
  depois: [] as Promise<unknown>[],
  opcoes: {} as Record<string, unknown>,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (f: () => Promise<unknown>) => h.depois.push(f()) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (h.cookie ? { value: h.cookie } : undefined),
    set: (_n: string, v: string, o: Record<string, unknown>) => {
      h.cookie = v;
      h.opcoes = o;
    },
  }),
}));
vi.mock("@/lib/auth/avisos-de-login", () => ({ avisarDispositivoNovo: h.avisar }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: async (_c: string, id: string) => ({ data: h.linhas.filter((l) => l.user_id === id), error: h.falha }),
      }),
      upsert: async (l: { user_id: string; token_hash: string }) => {
        if (!h.linhas.some((x) => x.user_id === l.user_id && x.token_hash === l.token_hash)) h.linhas.push(l);
        return { error: null };
      },
      delete: () => ({ eq: () => ({ lt: async () => ({ error: null }) }) }),
    }),
  }),
}));

import { reconhecerDispositivo } from "./dispositivo-conhecido";

const ACESSO = { ip: "203.0.113.9", userAgent: "Chrome/140", requestId: "r1" };
const entrar = async (id: string) => {
  await reconhecerDispositivo(id, ACESSO);
  await Promise.all(h.depois);
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(h, { cookie: undefined, linhas: [], falha: null, depois: [] });
});

describe("dispositivo conhecido", () => {
  it("o primeiro navegador da pessoa só é registrado, sem e-mail", async () => {
    await entrar("ana");
    expect(h.linhas).toHaveLength(1);
    expect(h.avisar).not.toHaveBeenCalled();
    expect(h.linhas[0]!.token_hash).toBe(createHash("sha256").update(h.cookie!).digest("hex"));
    expect(h.opcoes).toMatchObject({ httpOnly: true, sameSite: "lax" });
  });

  it("o mesmo navegador não avisa de novo; outro navegador avisa uma vez", async () => {
    await entrar("ana");
    await entrar("ana");
    expect(h.avisar).not.toHaveBeenCalled();
    h.cookie = undefined;
    await entrar("ana");
    await entrar("ana");
    expect(h.avisar).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.login_dispositivo_novo", actorUserId: "ana", metadata: { email: "enviado" } }),
    );
  });

  it("duas pessoas no mesmo navegador: o cookie fica, e cada uma tem o seu registro", async () => {
    await entrar("ana");
    const antes = h.cookie;
    await entrar("bia");
    await entrar("ana");
    expect(h.cookie).toBe(antes);
    expect(h.avisar).not.toHaveBeenCalled();
  });

  it("banco fora do ar não derruba a entrada", async () => {
    h.falha = { message: "fora do ar" };
    await expect(reconhecerDispositivo("ana", ACESSO)).resolves.toBeUndefined();
    expect(h.avisar).not.toHaveBeenCalled();
  });
});
