// @vitest-environment node
/**
 * A TELA DA LOJA INTEGRADA SÓ EXISTE COM O MÓDULO LIGADO (#5315).
 *
 * O defeito medido: não havia tela nenhuma. Aqui ficam as duas metades que a
 * porta e o gate prometem:
 *   - desligado (padrão de fábrica): `notFound()`, sem consultar integração;
 *   - ligado: a tela aparece, com o formulário quando não há conexão e com a
 *     loja conectada quando há.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ligado: false,
  integracao: null as Record<string, unknown> | null,
  leituras: 0,
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("@/lib/instalacao/modulos", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/instalacao/modulos")>();
  return {
    ...original,
    moduloLigado: vi.fn(async (_db: unknown, modulo: string) => {
      expect(modulo).toBe("loja_integrada");
      return h.ligado;
    }),
  };
});

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({
    id: "user-1",
    support: null,
    is_platform_admin: false,
    locale: "pt-BR",
  })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: "org-1", role: "admin" })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      if (tabela !== "tenant_integrations") throw new Error(`tabela inesperada: ${tabela}`);
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        maybeSingle: async () => {
          h.leituras += 1;
          return { data: h.integracao, error: null };
        },
      };
      return consulta;
    },
  }),
}));

import LojaIntegradaIntegrationPage from "@/app/app/integrations/loja-integrada/page";

beforeEach(() => {
  h.ligado = false;
  h.integracao = null;
  h.leituras = 0;
});

describe("tela da Loja Integrada", () => {
  it("com o módulo desligado responde notFound e não lê a integração", async () => {
    await expect(LojaIntegradaIntegrationPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.leituras).toBe(0);
  });

  it("com o módulo ligado e sem conexão mostra o formulário", async () => {
    h.ligado = true;

    const html = renderToStaticMarkup(await LojaIntegradaIntegrationPage());

    expect(html).toContain("Loja Integrada");
    expect(html).toContain("Conectar Loja Integrada");
    expect(html).toContain("Chave da loja");
    expect(html).toContain("Segredo do webhook");
    expect(h.leituras).toBe(1);
  });

  it("com a loja conectada mostra a chave que está gravada", async () => {
    h.ligado = true;
    h.integracao = {
      id: "integracao-1",
      status: "healthy",
      store_metadata: { store_id: "12345" },
      updated_at: "2026-12-01T12:00:00.000Z",
    };

    const html = renderToStaticMarkup(await LojaIntegradaIntegrationPage());

    expect(html).toContain("Conectado");
    expect(html).toContain("#12345");
  });
});
