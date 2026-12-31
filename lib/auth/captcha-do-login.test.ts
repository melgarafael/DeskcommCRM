import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ valor: vi.fn(), warn: vi.fn() }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: h.valor }));
vi.mock("@/lib/logger", () => ({ logger: { warn: h.warn } }));

import { conferirCaptcha, escreverCaptcha, lerCaptchaDoLogin, type CaptchaDoLogin } from "./captcha-do-login";

const TURNSTILE: CaptchaDoLogin = {
  provedor: "turnstile",
  chavePublica: "1x00000000000000000000AA",
  segredo: "1x0000000000000000000000000000000AA",
};
const HCAPTCHA: CaptchaDoLogin = {
  provedor: "hcaptcha",
  chavePublica: "10000000-ffff-ffff-ffff-000000000001",
  segredo: "0x0000000000000000000000000000000000000000",
};

const responde = (corpo: unknown, status = 200) =>
  vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(corpo), { status }));

beforeEach(() => vi.clearAllMocks());

describe("leitura da configuração", () => {
  it.each([TURNSTILE, HCAPTCHA])("lê o que a tela gravou ($provedor)", async (c) => {
    h.valor.mockResolvedValue({ valor: escreverCaptcha(c), fonte: "banco" });
    expect(await lerCaptchaDoLogin()).toEqual(c);
  });

  it.each([
    ["sem linha", { valor: null, fonte: "ausente" }],
    ["valor do arquivo do servidor, que não passou pelo teste", { valor: escreverCaptcha(TURNSTILE), fonte: "ambiente" }],
    ["provedor desconhecido", { valor: "outro:1x00000000000000000000AA:1x0000000000000000000000000000000AA", fonte: "banco" }],
    ["sem segredo", { valor: "turnstile:1x00000000000000000000AA", fonte: "banco" }],
  ])("%s: desligado", async (_caso, lido) => {
    h.valor.mockResolvedValue(lido);
    expect(await lerCaptchaDoLogin()).toBeNull();
  });
});

describe("conferência do token", () => {
  it("Turnstile: manda segredo e token, sem o IP da pessoa", async () => {
    const f = responde({ success: true, action: "login" });
    expect(await conferirCaptcha(TURNSTILE, "token", f as never)).toBe(true);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({ secret: TURNSTILE.segredo, response: "token" });
  });

  it("hCaptcha: amarra o token à chave pública", async () => {
    const f = responde({ success: true });
    expect(await conferirCaptcha(HCAPTCHA, "token", f as never)).toBe(true);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://api.hcaptcha.com/siteverify");
    expect((init!.body as URLSearchParams).get("sitekey")).toBe(HCAPTCHA.chavePublica);
  });

  it("recusa token de outro formulário do mesmo widget", async () => {
    expect(await conferirCaptcha(TURNSTILE, "token", responde({ success: true, action: "webchat" }) as never)).toBe(false);
  });

  it.each([
    ["desafio recusado", responde({ success: false })],
    ["erro do provedor", responde({ success: true }, 500)],
    ["corpo vazio", responde(null)],
    ["provedor fora do ar", vi.fn(async () => { throw new Error("rede"); })],
  ])("%s: falha fechada", async (_caso, f) => {
    expect(await conferirCaptcha(TURNSTILE, "token", f as never)).toBe(false);
  });

  it.each([undefined, null, "", 1, "x".repeat(8193)])("token inválido nem sai do servidor", async (token) => {
    const f = responde({ success: true });
    expect(await conferirCaptcha(TURNSTILE, token, f as never)).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});
