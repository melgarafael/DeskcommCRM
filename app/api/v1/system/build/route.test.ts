import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadAuthUser } from "@/lib/auth/server";

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));

import { GET } from "./route";

beforeEach(() => {
  vi.mocked(loadAuthUser).mockReset();
  vi.unstubAllEnvs();
});

describe("GET /api/v1/system/build", () => {
  it("sem sessão: 401 e nenhuma versão no corpo", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null);
    vi.stubEnv("APP_VERSION", "1.2.3");
    const res = await GET();
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain("1.2.3");
  });

  it("com sessão: devolve a versão da imagem, sem cache", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue({ id: "u1" } as never);
    vi.stubEnv("APP_VERSION", "1.2.3");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ data: { version: "1.2.3" } });
  });

  it("imagem sem versão gravada: devolve 'desconhecido' (a aba não compara)", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue({ id: "u1" } as never);
    vi.stubEnv("APP_VERSION", "");
    const res = await GET();
    expect(await res.json()).toEqual({ data: { version: "desconhecido" } });
  });
});
