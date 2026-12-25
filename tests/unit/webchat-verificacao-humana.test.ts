import { beforeEach, describe, expect, it, vi } from "vitest";

import { montarJanela } from "@/lib/channels/webchat/janela-html";
import { chaveDaVerificacaoHumana, verificarHumano } from "@/lib/channels/webchat/verificacao-humana";

const h = vi.hoisted(() => ({ env: {} as Record<string, string> }));
vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));

const responde = (corpo: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(corpo), { status })) as unknown as typeof fetch;

describe("verificação humana do chat no site", () => {
  beforeEach(() => {
    h.env.TURNSTILE_SITE_KEY = "0xpublica";
    h.env.TURNSTILE_SECRET_KEY = "segredo";
  });

  it("só liga com as duas variáveis", () => {
    expect(chaveDaVerificacaoHumana()).toBe("0xpublica");
    h.env.TURNSTILE_SECRET_KEY = " ";
    expect(chaveDaVerificacaoHumana()).toBeNull();
    h.env.TURNSTILE_SECRET_KEY = "segredo";
    h.env.TURNSTILE_SITE_KEY = "";
    expect(chaveDaVerificacaoHumana()).toBeNull();
  });

  it("aceita só sucesso com a action do chat; o resto falha fechado", async () => {
    expect(await verificarHumano("t", responde({ success: true, action: "webchat" }))).toBe(true);
    expect(await verificarHumano("t", responde({ success: true, action: "contato" }))).toBe(false);
    expect(await verificarHumano("t", responde({ success: false, action: "webchat" }))).toBe(false);
    expect(await verificarHumano("t", responde({ success: true, action: "webchat" }, 500))).toBe(false);
    expect(await verificarHumano("t", responde(null))).toBe(false);
    const semRede = vi.fn().mockRejectedValue(new Error("rede")) as unknown as typeof fetch;
    expect(await verificarHumano("t", semRede)).toBe(false);
  });

  it("a CSP só libera a Cloudflare com a verificação ligada, e o segredo nunca vai ao HTML", () => {
    const janela = (chaveDaVerificacao: string | null) =>
      montarJanela({
        chave: "wck_teste",
        marca: {
          nome: "Loja",
          logoUrl: null,
          accent: "#506d48",
          accentFg: "#ffffff",
          origens: { nome: "padrao", cor: "padrao" },
        },
        config: {},
        controlador: { razaoSocial: null, politicaUrl: null },
        origens: [],
        chaveDaVerificacao,
      });
    expect(janela(null).csp).not.toContain("cloudflare");
    const ligada = janela("0xpublica");
    expect(ligada.csp).toContain("script-src 'self' https://challenges.cloudflare.com");
    expect(ligada.csp).toContain("frame-src https://challenges.cloudflare.com");
    expect(ligada.html).toContain("0xpublica");
    expect(ligada.html).not.toContain("segredo");
  });
});
