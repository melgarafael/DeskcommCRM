/**
 * O destino do link de captura do Google Ads, por aparelho (#5352).
 *
 * No computador, `wa.me` abre uma página intermediária antes do WhatsApp Web:
 * um clique a mais no funil que o anúncio acabou de pagar. Quem chega de
 * desktop vai direto para `web.whatsapp.com/send`; quem chega de celular
 * continua no `wa.me`, que é o que abre o aplicativo. Em ambos, o `[ref:...]`
 * do clique tem de chegar inteiro — trocar o destino não pode custar a
 * atribuição.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const estado = vi.hoisted(() => ({
  organizacao: { id: "org-a" } as { id: string } | null,
  config: {
    whatsapp_e164: "+55 11 98888-7777",
    message_template: "Olá! Vim pelo site. [ref:{token}]",
    enabled: true,
  } as { whatsapp_e164: string; message_template: string; enabled: boolean } | null,
  inserts: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "google_ads_click_refs") {
        return {
          insert: async (valores: Record<string, unknown>) => {
            estado.inserts.push(valores);
            return { error: null };
          },
        };
      }
      const consulta: Record<string, unknown> = {};
      consulta.select = () => consulta;
      consulta.eq = () => consulta;
      consulta.maybeSingle = async () => ({
        data: tabela === "organizations" ? estado.organizacao : estado.config,
        error: null,
      });
      return consulta;
    },
  }),
}));

import { GET } from "@/app/api/v1/anuncios/google/[org]/route";
import { aparelhoDoClique } from "@/lib/plataformas-de-anuncio/pagina-de-captura";

const UA_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UA_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const UA_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const UA_ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const chamar = (query: string, userAgent: string) =>
  GET(
    new NextRequest(`https://crm.example/api/v1/anuncios/google/acme${query}`, {
      headers: { "x-forwarded-for": "203.0.113.7", "user-agent": userAgent },
    }),
    { params: Promise.resolve({ org: "acme" }) },
  );

const CLIQUE = "?gclid=Cj0KCQjw-click-de-teste&utm_campaign=pesquisa-marca";

beforeEach(() => {
  estado.organizacao = { id: "org-a" };
  estado.config = {
    whatsapp_e164: "+55 11 98888-7777",
    message_template: "Olá! Vim pelo site. [ref:{token}]",
    enabled: true,
  };
  estado.inserts = [];
});

describe("GET /api/v1/anuncios/google/[org] por aparelho", () => {
  it("computador vai DIRETO para o WhatsApp Web, com o ref do clique no texto", async () => {
    const resposta = await chamar(CLIQUE, UA_WINDOWS);

    expect(resposta.status).toBe(302);
    const destino = new URL(resposta.headers.get("location") ?? "");
    expect(destino.origin).toBe("https://web.whatsapp.com");
    expect(destino.pathname).toBe("/send");
    expect(destino.searchParams.get("phone")).toBe("5511988887777");
    // O [ref:...] não pode se perder na troca de destino: é ele que casa o
    // clique do anúncio com a conversa que chega no CRM.
    const token = estado.inserts[0]?.token as string;
    expect(token).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);
    expect(destino.searchParams.get("text")).toBe(`Olá! Vim pelo site. [ref:${token}]`);
  });

  it("Mac também é computador — o desktop não é só Windows", async () => {
    const resposta = await chamar(CLIQUE, UA_MAC);

    expect(resposta.status).toBe(302);
    expect(new URL(resposta.headers.get("location") ?? "").origin).toBe(
      "https://web.whatsapp.com",
    );
  });

  it("celular continua no wa.me, com o mesmo ref", async () => {
    for (const ua of [UA_IPHONE, UA_ANDROID]) {
      estado.inserts = [];
      const resposta = await chamar(CLIQUE, ua);

      expect(resposta.status).toBe(302);
      const destino = new URL(resposta.headers.get("location") ?? "");
      expect(destino.origin).toBe("https://wa.me");
      expect(destino.pathname).toBe("/5511988887777");
      const token = estado.inserts[0]?.token as string;
      expect(destino.searchParams.get("text")).toBe(`Olá! Vim pelo site. [ref:${token}]`);
    }
  });

  it("computador sem identificador do Google: WhatsApp Web, sem ref inventado", async () => {
    const resposta = await chamar("", UA_WINDOWS);

    expect(resposta.status).toBe(302);
    const destino = new URL(resposta.headers.get("location") ?? "");
    expect(destino.origin).toBe("https://web.whatsapp.com");
    expect(destino.searchParams.get("text")).toBe("Olá! Vim pelo site.");
    expect(estado.inserts).toHaveLength(0);
  });
});

describe("aparelhoDoClique", () => {
  const comUA = (ua: string) =>
    aparelhoDoClique(new NextRequest("https://crm.example/x", { headers: { "user-agent": ua } }));

  it("User-Agent ausente ou de robô fica no caminho de sempre", () => {
    // Pré-visualização de link e robô não usam WhatsApp Web: mudar a rota
    // deles não paga clique nenhum e só muda o que esses lados consomem.
    expect(aparelhoDoClique(new NextRequest("https://crm.example/x"))).toBe("celular");
    expect(comUA("curl/8.5.0")).toBe("celular");
  });

  it("iPad moderno se declara Macintosh, mas ainda é celular", () => {
    expect(
      comUA(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("celular");
    expect(comUA("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0")).toBe(
      "computador",
    );
  });
});
