import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  usuario: vi.fn(async (): Promise<{ id: string; is_platform_admin: boolean } | null> => ({
    id: "atendente",
    is_platform_admin: false,
  })),
  aviso: vi.fn(async (): Promise<unknown> => null),
}));

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: mocks.usuario }));
vi.mock("@/lib/system/agendamento", () => ({ avisoDaAtualizacao: mocks.aviso }));

import { GET } from "./route";

const chamar = () => GET(new NextRequest("http://localhost/api/v1/system/update/notice"));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.usuario.mockResolvedValue({ id: "atendente", is_platform_admin: false });
});

describe("GET /api/v1/system/update/notice", () => {
  it("exige sessão: 401 unauthenticated e nem consulta o aviso", async () => {
    mocks.usuario.mockResolvedValueOnce(null);
    const res = await chamar();
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("unauthenticated");
    expect(mocks.aviso).not.toHaveBeenCalled();
  });

  it("qualquer usuário autenticado lê o aviso — não precisa ser dono do servidor", async () => {
    mocks.aviso.mockResolvedValueOnce({
      inicio_previsto: "2026-12-20T08:00:00.000Z",
      fase: "agendada",
    });
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { aviso: { inicio_previsto: "2026-12-20T08:00:00.000Z", fase: "agendada" } },
    });
  });

  it("sem agendamento: `aviso` é null", async () => {
    const res = await chamar();
    expect((await res.json()).data).toEqual({ aviso: null });
  });

  it("nunca guarda em cache: private, no-store", async () => {
    const res = await chamar();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("⭐ o corpo nunca expõe versão-alvo, autor nem motivo de adiamento", async () => {
    // Mesmo que o retrato interno tivesse esses campos, a rota devolve só o que o
    // cálculo do aviso entrega: início e fase.
    mocks.aviso.mockResolvedValueOnce({
      inicio_previsto: "2026-12-20T08:00:00.000Z",
      fase: "em_andamento",
    });
    const texto = JSON.stringify(await (await chamar()).json());
    for (const proibido of ["to_version", "created_by", "deferred_reason", "run_id", "1.1.0"]) {
      expect(texto).not.toContain(proibido);
    }
  });
});
