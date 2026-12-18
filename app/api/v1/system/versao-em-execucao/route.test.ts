import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser } }),
}));

import { GET } from "./route";

beforeEach(() => {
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
});
