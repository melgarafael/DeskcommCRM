/**
 * Issue #6142 — regra contextual da senha escolhida: recusa senha que contém
 * o nome da marca resolvida (instalação ou organização) ou a parte local do
 * e-mail (quando ela tem 4 caracteres ou mais), sem alterar o login.
 */
import { describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";

import { loginSchema } from "./schemas";
import { MENSAGEM_DA_SENHA_CONTEXTUAL, senhaContemContextoPessoal } from "./senha-contextual";

const SENHA_BOA = "V7k#pQ2$mZ9x";

describe("senhaContemContextoPessoal (#6142)", () => {
  it("recusa senha que contém o nome da marca resolvida com qualquer sufixo/prefixo ou caixa", () => {
    expect(senhaContemContextoPessoal("MinhaMarca2026!", { marca: "MinhaMarca" })).toBe(true);
    expect(senhaContemContextoPessoal("  MINHAMARCA#99  ", { marca: "MinhaMarca" })).toBe(true);
    expect(senhaContemContextoPessoal("x9!minhamarca#2026", { marca: "MinhaMarca" })).toBe(true);
    expect(senhaContemContextoPessoal("ClinicaVida#2026", { marca: "Clinica Vida" })).toBe(true);
    expect(senhaContemContextoPessoal("clinica vida 2026!", { marca: "Clinica Vida" })).toBe(true);
  });

  it("recusa senha que contém a parte local do e-mail quando tem 4 caracteres ou mais", () => {
    expect(
      senhaContemContextoPessoal("Joao#2026Seguro", { email: "joao@empresa.test" }),
    ).toBe(true);
    expect(
      senhaContemContextoPessoal("  MARIA.SILVA#99  ", { email: "  Maria.Silva@empresa.test  " }),
    ).toBe(true);
    expect(
      senhaContemContextoPessoal("X9!abcd#7722", { email: "abcd@empresa.test" }),
    ).toBe(true);
  });

  it("não recusa quando a parte local do e-mail tem menos de 4 caracteres", () => {
    expect(
      senhaContemContextoPessoal("Ana!Seguro#9876", { email: "ana@empresa.test", marca: "AcmeCRM" }),
    ).toBe(false);
    expect(
      senhaContemContextoPessoal("ab!Seguro#9876", { email: "ab@empresa.test", marca: "AcmeCRM" }),
    ).toBe(false);
  });

  it("aceita senha boa que não contém a marca nem a parte local do e-mail", () => {
    expect(
      senhaContemContextoPessoal(SENHA_BOA, {
        marca: "MinhaMarca",
        email: "rafael.silva@empresa.test",
      }),
    ).toBe(false);
  });

  it("não altera o login para quem já tem senha antiga (inclusive com 8 chars, marca ou e-mail)", () => {
    expect(
      loginSchema.safeParse({ email: "rafael@empresa.test", password: "rafael12" }).success,
    ).toBe(true);
    expect(
      loginSchema.safeParse({ email: "pessoa@empresa.test", password: "MinhaMarca1" }).success,
    ).toBe(true);
  });

  it("traduz a mensagem via traduzir() para os idiomas servidos", () => {
    expect(traduzir(MENSAGEM_DA_SENHA_CONTEXTUAL, "pt-BR")).toBe(MENSAGEM_DA_SENHA_CONTEXTUAL);
    expect(traduzir(MENSAGEM_DA_SENHA_CONTEXTUAL, "es")).toBe(
      "La contraseña no puede contener el nombre de la marca ni tu correo",
    );
    expect(traduzir(MENSAGEM_DA_SENHA_CONTEXTUAL, "en")).toBe(
      "The password cannot contain the brand name or your email",
    );
  });
});
