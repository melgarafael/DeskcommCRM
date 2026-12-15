import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const m = vi.hoisted(() => ({ admin: vi.fn(), rate: vi.fn(), dest: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.admin }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: m.rate }));
vi.mock("@/lib/plataformas-de-anuncio/rastreio/links", () => ({ destinoDoLink: m.dest }));
import { GET } from "@/app/api/v1/rastreio/[id]/route";
import { logger } from "@/lib/logger";
const id = "12345678-1234-4123-8123-123456789012";
const q = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn() };
const request = (key = id, headers: Record<string, string> = { "x-forwarded-for": "192.0.2.1" }) =>
  new NextRequest(
    `https://crm.test/api/v1/rastreio/${key}?organization_id=org-b&to=https://evil.test`,
    { headers },
  );
beforeEach(() => {
  vi.clearAllMocks();
  m.admin.mockReturnValue({ from: () => q });
  m.rate.mockResolvedValue({ allowed: true });
  m.dest.mockResolvedValue("https://wa.me/5511999999999?text=teste");
  q.maybeSingle.mockResolvedValue({
    data: { id, organization_id: "org-a", enabled: true },
    error: null,
  });
});
describe("rota pública do link", () => {
  it("usa a organização persistida e responde sem cache", async () => {
    const r = await GET(request(), { params: Promise.resolve({ id }) });
    expect(r.status).toBe(302);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("location")).toContain("https://wa.me/");
    expect(q.eq).toHaveBeenCalledWith("id", id);
    expect(q.eq).toHaveBeenCalledWith("enabled", true);
    expect(m.dest.mock.calls[0]![1].organization_id).toBe("org-a");
  });
  it("repassa os cabeçalhos da requisição para destinoDoLink capturar IP e navegador (K5)", async () => {
    const r = await GET(
      request(id, {
        "x-forwarded-for": "192.0.2.88",
        "user-agent": "NavegadorSintetico/1.0 (Teste)",
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(r.status).toBe(302);
    const headersPassados = m.dest.mock.calls[0]![3] as Headers | undefined;
    expect(headersPassados).toBeInstanceOf(Headers);
    expect(headersPassados?.get("x-forwarded-for")).toBe("192.0.2.88");
    expect(headersPassados?.get("user-agent")).toBe("NavegadorSintetico/1.0 (Teste)");
  });
  it("U23: rota do link rastreável no caminho feliz não loga IP, navegador, fbc ou fbp (K9)", async () => {
    const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const debugSpy = vi.spyOn(logger, "debug").mockImplementation(() => {});
    try {
      const ip = "192.0.2.89";
      const ua = "NavegadorSintetico/1.0 (U23Rota)";
      const fbc = "fb.1.1700000000123.IwU23Rota";
      const fbp = "fb.1.1700000000123.8989898989";
      const req = new NextRequest(
        `https://crm.test/api/v1/rastreio/${id}?fbclid=IwU23Rota&fbc=${fbc}&fbp=${fbp}`,
        { headers: { "x-forwarded-for": ip, "user-agent": ua } },
      );
      const r = await GET(req, { params: Promise.resolve({ id }) });
      expect(r.status).toBe(302);
      const tudoLogado = JSON.stringify([
        ...infoSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
        ...debugSpy.mock.calls,
      ]);
      expect(tudoLogado).not.toContain(ip);
      expect(tudoLogado).not.toContain(ua);
      expect(tudoLogado).not.toContain(fbc);
      expect(tudoLogado).not.toContain(fbp);
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      debugSpy.mockRestore();
    }
  });
  it("link inexistente/desativado não cria clique", async () => {
    q.maybeSingle.mockResolvedValue({ data: null, error: null });
    expect((await GET(request(), { params: Promise.resolve({ id }) })).status).toBe(404);
    expect(m.dest).not.toHaveBeenCalled();
  });
  it("UUID inválido não consulta o banco", async () => {
    expect((await GET(request("bad"), { params: Promise.resolve({ id: "bad" }) })).status).toBe(
      404,
    );
    expect(m.admin).not.toHaveBeenCalled();
  });
  it("limite bloqueia antes da consulta", async () => {
    m.rate.mockResolvedValue({ allowed: false });
    const r = await GET(request(), { params: Promise.resolve({ id }) });
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("60");
    expect(m.admin).not.toHaveBeenCalled();
  });
});
