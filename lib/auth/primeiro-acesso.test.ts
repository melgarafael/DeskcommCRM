import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "s".repeat(40), NEXT_PUBLIC_APP_URL: "https://app.exemplo.com/" } }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { abrirPrimeiroAcesso, donoDoPrimeiroAcesso, linkDoPrimeiroAcesso } from "./primeiro-acesso";

const ANA = "11111111-1111-4111-8111-111111111111";
const BIA = "22222222-2222-4222-8222-222222222222";
const DIA = 86_400_000;
const token = (link: string) => new URL(link).searchParams.get("token_hash")!;

const getUserById = vi.fn();
const generateLink = vi.fn();
const admin = { auth: { admin: { getUserById, generateLink } } } as never;

beforeEach(() => {
  vi.clearAllMocks();
  getUserById.mockResolvedValue({ data: { user: { id: ANA, email: "ana@loja.test", app_metadata: { senha_pendente: true } } }, error: null });
  generateLink.mockResolvedValue({ data: { properties: { hashed_token: "do-provedor" } }, error: null });
});

describe("o link do primeiro acesso", () => {
  it("⭐ vale dias, não uma hora, e aponta para /auth/confirm sem barra dobrada", () => {
    const link = linkDoPrimeiroAcesso(ANA);
    expect(link).toMatch(/^https:\/\/app\.exemplo\.com\/auth\/confirm\?type=primeiro_acesso&token_hash=/);
    expect(donoDoPrimeiroAcesso(token(link), Date.now() + 14 * DIA)).toBe(ANA);
    expect(donoDoPrimeiroAcesso(token(link), Date.now() + 31 * DIA)).toBeNull();
  });

  it("⭐ trocar a pessoa ou a data invalida a assinatura", () => {
    const [, vence, assinatura] = token(linkDoPrimeiroAcesso(ANA)).split(".") as [string, string, string];
    expect(donoDoPrimeiroAcesso(`${BIA}.${vence}.${assinatura}`)).toBeNull();
    expect(donoDoPrimeiroAcesso(`${ANA}.${Number(vence) + 1}.${assinatura}`)).toBeNull();
    for (const lixo of [null, "", "abc", `${ANA}.${vence}`, `${ANA}.${vence}.${"0".repeat(64)}`]) expect(donoDoPrimeiroAcesso(lixo)).toBeNull();
  });

  it("⭐ senha já criada: o link antigo não abre mais nada", async () => {
    getUserById.mockResolvedValue({ data: { user: { id: ANA, email: "ana@loja.test", app_metadata: {} } }, error: null });
    expect(await abrirPrimeiroAcesso(admin, token(linkDoPrimeiroAcesso(ANA)))).toEqual({ tipo: "ja_tem_senha" });
    expect(generateLink).not.toHaveBeenCalled();
  });

  it("a marca que vale é a do servidor: `user_metadata` a própria pessoa escreve", async () => {
    getUserById.mockResolvedValue({ data: { user: { id: ANA, email: "ana@loja.test", app_metadata: {}, user_metadata: { senha_pendente: true } } }, error: null });
    expect((await abrirPrimeiroAcesso(admin, token(linkDoPrimeiroAcesso(ANA)))).tipo).toBe("ja_tem_senha");
  });

  it("pendente: troca pelo link de uso único do provedor, para o e-mail da CONTA", async () => {
    expect(await abrirPrimeiroAcesso(admin, token(linkDoPrimeiroAcesso(ANA)))).toEqual({ tipo: "abrir", tokenHash: "do-provedor" });
    expect(generateLink).toHaveBeenCalledWith({ type: "recovery", email: "ana@loja.test" });
  });

  it("token forjado não chega ao provedor de auth", async () => {
    expect(await abrirPrimeiroAcesso(admin, `${ANA}.9999999999.${"a".repeat(64)}`)).toEqual({ tipo: "invalido" });
    expect(getUserById).not.toHaveBeenCalled();
  });
});
