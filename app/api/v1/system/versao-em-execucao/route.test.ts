import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser } }),
}));

const cookiesDaRequisicao = vi.hoisted(() => ({ lista: [] as { name: string; value: string }[] }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => cookiesDaRequisicao.lista }),
}));

import { esquecerTudo } from "@/lib/auth/cache-curto";

import { GET } from "./route";

function cookieDeSessao(): { name: string; value: string } {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const expiraEm = Math.floor(Date.now() / 1000) + 3600;
  const token = `${b64({ alg: "HS256" })}.${b64({ sub: "u1", exp: expiraEm })}.assinatura`;
  return {
    name: "sb-teste-auth",
    value: `base64-${b64({ access_token: token, refresh_token: "r", expires_at: expiraEm })}`,
  };
}

beforeEach(() => {
  cookiesDaRequisicao.lista = [];
  esquecerTudo();
  getUser.mockReset();
  vi.unstubAllEnvs();
});

describe("GET /api/v1/system/versao-em-execucao", () => {
  it("sem sessão: 401, sem cache e nenhuma versão no corpo", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null });
    vi.stubEnv("APP_VERSION", "1.2.3");
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(JSON.stringify(await res.json())).not.toContain("1.2.3");
  });

  it("JWT recusado pelo serviço de autenticação: 401", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { message: "jwt expired" } });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("com sessão: devolve a versão da imagem, sem cache", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    vi.stubEnv("APP_VERSION", "1.2.3");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ data: { version: "1.2.3" } });
  });

  it("imagem sem versão gravada: devolve 'desconhecido' (a aba não compara)", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    vi.stubEnv("APP_VERSION", "");
    const res = await GET();
    expect(await res.json()).toEqual({ data: { version: "desconhecido" } });
  });

  it("sessão reconhecível: duas chamadas seguidas fazem uma ida só ao getUser (cache de sessão)", async () => {
    cookiesDaRequisicao.lista = [cookieDeSessao()];
    getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    expect((await GET()).status).toBe(200);
    expect((await GET()).status).toBe(200);
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it("sem cookie de sessão: não há cache, cada chamada vai ao getUser", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    await GET();
    await GET();
    expect(getUser).toHaveBeenCalledTimes(2);
  });
});
