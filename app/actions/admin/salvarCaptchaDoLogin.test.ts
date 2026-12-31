import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  escrita: vi.fn(),
  gravar: vi.fn(),
  voltar: vi.fn(),
  audit: vi.fn(),
  conferir: vi.fn(),
}));
vi.mock("@/lib/auth/escritaDeAdminOuRecusa", () => ({ escritaDeAdminOuRecusa: h.escrita }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/instalacao/config", () => ({
  gravarPelaTela: h.gravar,
  voltarAoAmbiente: h.voltar,
  valorDaInstalacao: vi.fn(),
}));
vi.mock("@/lib/auth/captcha-do-login", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  conferirCaptcha: h.conferir,
}));

import { desligarCaptchaDoLogin, ligarCaptchaDoLogin } from "./salvarCaptchaDoLogin";

const ENTRADA = {
  provedor: "hcaptcha",
  chavePublica: " 10000000-ffff-ffff-ffff-000000000001 ",
  segredo: "0x0000000000000000000000000000000000001234",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.escrita.mockResolvedValue({ ok: true, ctx: { user: { id: "dono" } } });
  h.gravar.mockResolvedValue({ ok: true });
  h.voltar.mockResolvedValue({ ok: true });
  h.conferir.mockResolvedValue(true);
});

describe("ligar e desligar o captcha do login", () => {
  it("quem não administra a instalação não liga nem desliga", async () => {
    h.escrita.mockResolvedValue({ ok: false, error: "forbidden" });
    expect((await ligarCaptchaDoLogin(ENTRADA, "token")).ok).toBe(false);
    expect((await desligarCaptchaDoLogin()).ok).toBe(false);
    expect(h.gravar).not.toHaveBeenCalled();
    expect(h.voltar).not.toHaveBeenCalled();
  });

  it("só liga quando o token resolvido na tela passa com as chaves digitadas", async () => {
    h.conferir.mockResolvedValue(false);
    expect(await ligarCaptchaDoLogin(ENTRADA, "token")).toEqual({ ok: false, error: "captcha_recusado" });
    expect(h.gravar).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("chave que quebraria o formato guardado é recusada", async () => {
    expect(await ligarCaptchaDoLogin({ ...ENTRADA, segredo: "abc:def:ghijkl" }, "token")).toEqual({
      ok: false,
      error: "invalid_input",
    });
  });

  it("liga cifrado, devolve só a parte pública e não audita o segredo", async () => {
    const r = await ligarCaptchaDoLogin(ENTRADA, "token");
    expect(r).toEqual({
      ok: true,
      ligado: { provedor: "hcaptcha", chavePublica: "10000000-ffff-ffff-ffff-000000000001" },
    });
    expect(h.gravar).toHaveBeenCalledWith(
      "LOGIN_CAPTCHA",
      `hcaptcha:10000000-ffff-ffff-ffff-000000000001:${ENTRADA.segredo}`,
      { ehSegredo: true, ator: "dono" },
    );
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(ENTRADA.segredo);
  });

  it("desligar apaga a linha e audita", async () => {
    expect(await desligarCaptchaDoLogin()).toEqual({ ok: true, ligado: null });
    expect(h.voltar).toHaveBeenCalledWith("LOGIN_CAPTCHA");
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "platform.config_reset" }));
  });
});
