import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ abrir: vi.fn(), permitido: true, baldes: [] as string[] }));
vi.mock("@/lib/cobranca/compra-direta", () => ({
  abrirCompraDireta: h.abrir,
  CAMINHO_DA_VOLTA_DA_COMPRA: "/compra",
  rastroDoAnuncio: (busca: URLSearchParams, navegador: string | null) => ({ busca: busca.get("fbc") ?? "", navegador: navegador ?? "" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (balde: string) => {
    h.baldes.push(balde);
    return { allowed: h.permitido };
  },
}));

import { GET } from "./route";

const PLANO = "22222222-2222-4222-8222-222222222222";
const abrir = (busca = "") =>
  GET(new NextRequest(`http://localhost/comprar${busca}`, { headers: { "accept-language": "es-MX,es;q=0.9", "x-forwarded-for": "190.0.0.1", "user-agent": "Navegador/1" } }));

beforeEach(() => {
  vi.clearAllMocks();
  h.permitido = true;
  h.baldes = [];
  h.abrir.mockResolvedValue("https://pagar.exemplo/x");
});

describe("GET /comprar", () => {
  it("⭐ manda direto ao checkout, no idioma do navegador, sem cache nem indexação", async () => {
    const r = await abrir(`?plano=${PLANO}&fbc=clique`);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://pagar.exemplo/x");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-robots-tag")).toBe("noindex");
    expect(h.abrir).toHaveBeenCalledWith(expect.anything(), {
      plano: PLANO,
      idioma: "es",
      ip: "190.0.0.1",
      rastro: { busca: "clique", navegador: "Navegador/1" },
    });
  });

  it.each([
    ["sem compra direta nesta instalação", () => h.abrir.mockResolvedValue(null), ""],
    ["provedor fora do ar", () => h.abrir.mockRejectedValue(new Error("rede")), ""],
    ["plano que não é id", () => undefined, "?plano=basico"],
  ])("%s: explica em /compra, nunca erro cru", async (_n, preparar, busca) => {
    preparar();
    const r = await abrir(busca);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toMatch(/\/compra\?motivo=indisponivel$/);
  });

  it("⭐ muitas tentativas do mesmo endereço: não abre checkout", async () => {
    h.permitido = false;
    expect((await abrir()).headers.get("location")).toMatch(/\/compra\?motivo=tentativas$/);
    expect(h.baldes).toEqual(["comprar:190.0.0.1"]);
    expect(h.abrir).not.toHaveBeenCalled();
  });
});
