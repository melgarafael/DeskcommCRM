/**
 * Issue #4743 (item 3) — a senha que a PESSOA escolhe passa a exigir 12
 * caracteres e a recusar escolhas previsíveis.
 *
 * Os TRÊS caminhos em que a pessoa escolhe a própria senha, com a mesma régua:
 * cadastro, aceite de convite e redefinição/troca. O LOGIN fica de fora de
 * propósito: quem já tem conta com 8 caracteres continua entrando, e a regra
 * nova age na próxima escolha de senha.
 *
 * A lista de senhas comuns é local e determinística — nenhum teste aqui toca a
 * rede (a consulta ao Have I Been Pwned é outra fatia).
 */
import { describe, expect, it } from "vitest";

import {
  loginSchema,
  MENSAGEM_DA_SENHA_COMUM,
  MENSAGEM_DA_SENHA_CURTA,
  MINIMO_DA_SENHA,
  resetPasswordSchema,
  SENHA_LONGA_DEMAIS,
  senhaForteSchema,
  signupComConviteSchema,
  signupSchema,
} from "./schemas";
import { ehSenhaComum, SENHAS_COMUNS } from "./senhas-comuns";

/** 11 caracteres: abaixo do mínimo novo, com letra, número e símbolo. */
const SENHA_11 = "V7k#pQ2$mZ9";
/** 12 caracteres aleatórios: passa no tamanho e na composição. */
const SENHA_BOA = "V7k#pQ2$mZ9x";
/** 73 bytes: 4 caracteres + 69 "b" (um byte cada). */
const SENHA_73_BYTES = `Aa1!${"b".repeat(69)}`;

const cadastro = (senha: string) => ({
  org_name: "Empresa Medida",
  email: "medida@example.com",
  password: senha,
  password_confirm: senha,
});

const convite = (senha: string) => ({
  full_name: "Ana Medida",
  email: "medida@example.com",
  password: senha,
  password_confirm: senha,
});

const redefinicao = (senha: string) => ({ password: senha, password_confirm: senha });

/** Os três caminhos, para o mesmo caso rodar em todos sem repetir o corpo. */
const CAMINHOS = [
  ["cadastro", signupSchema, cadastro],
  ["convite", signupComConviteSchema, convite],
  ["redefinição", resetPasswordSchema, redefinicao],
] as const;

function errosDaSenha(schema: (typeof CAMINHOS)[number][1], senha: string): string[] {
  const entrada =
    schema === signupSchema
      ? cadastro(senha)
      : schema === signupComConviteSchema
        ? convite(senha)
        : redefinicao(senha);
  const parsed = schema.safeParse(entrada);
  return parsed.success ? [] : (parsed.error.flatten().fieldErrors.password ?? []);
}

describe("senha forte — mínimo de 12 e senhas comuns (#4743)", () => {
  it("(a) 11 caracteres são recusados com a mensagem de tamanho nos três caminhos", () => {
    expect(SENHA_11).toHaveLength(11);

    for (const [nome, schema] of CAMINHOS) {
      const parsed = schema.safeParse(
        schema === signupSchema
          ? cadastro(SENHA_11)
          : schema === signupComConviteSchema
            ? convite(SENHA_11)
            : redefinicao(SENHA_11),
      );
      expect(parsed.success, `${nome} deveria recusar 11 caracteres`).toBe(false);
      expect(parsed.error?.flatten().fieldErrors.password, nome).toContain(
        MENSAGEM_DA_SENHA_CURTA,
      );
    }
  });

  it("(b) 12+ caracteres porém comuns são recusados com a mensagem de senha comum", () => {
    const comuns = ["123456789012", "senha1234567", "qwertyuiop12"];

    for (const senha of comuns) {
      expect(senha.length).toBeGreaterThanOrEqual(MINIMO_DA_SENHA);
      expect(ehSenhaComum(senha), `${senha} deveria estar na lista local`).toBe(true);

      for (const [nome, schema] of CAMINHOS) {
        const erros = errosDaSenha(schema, senha);
        expect(erros, `${nome} deveria recusar "${senha}"`).toContain(MENSAGEM_DA_SENHA_COMUM);
      }
    }
  });

  it("(b) a lista local tem pelo menos 200 entradas e compara sem caixa e sem espaços nas pontas", () => {
    expect(SENHAS_COMUNS.length).toBeGreaterThanOrEqual(200);
    expect(ehSenhaComum("  SENHA123  ")).toBe(true);
    expect(ehSenhaComum("deskcomm")).toBe(true);
    expect(ehSenhaComum(SENHA_BOA)).toBe(false);
  });

  it("(c) uma senha aleatória de 12 caracteres é aceita nos três caminhos", () => {
    expect(SENHA_BOA).toHaveLength(12);

    for (const [nome, schema] of CAMINHOS) {
      const parsed = schema.safeParse(
        schema === signupSchema
          ? cadastro(SENHA_BOA)
          : schema === signupComConviteSchema
            ? convite(SENHA_BOA)
            : redefinicao(SENHA_BOA),
      );
      expect(parsed.success, `${nome} deveria aceitar "${SENHA_BOA}"`).toBe(true);
    }
  });

  it("(d) o login continua aceitando 8 caracteres (compatibilidade de quem já tem conta)", () => {
    expect(loginSchema.safeParse({ email: "pessoa@example.com", password: "12345678" }).success).toBe(
      true,
    );
    // E continua exigindo os 8: o login não foi afrouxado.
    expect(loginSchema.safeParse({ email: "pessoa@example.com", password: "1234567" }).success).toBe(
      false,
    );
  });

  it("(e) 73 bytes continuam recusados com SENHA_LONGA_DEMAIS nos três caminhos", () => {
    expect(Buffer.byteLength(SENHA_73_BYTES, "utf8")).toBe(73);

    for (const [nome, schema] of CAMINHOS) {
      const erros = errosDaSenha(schema, SENHA_73_BYTES);
      expect(erros, `${nome} deveria recusar 73 bytes`).toContain(SENHA_LONGA_DEMAIS);
    }
  });

  it("recusa caractere repetido e sequência óbvia com a mensagem de senha comum", () => {
    const repetida = "zzzzzzzzzzzz";
    const sequencia = "abcdefghijkl1!";

    for (const senha of [repetida, sequencia]) {
      const parsed = signupSchema.safeParse(cadastro(senha));
      expect(parsed.success, `deveria recusar "${senha}"`).toBe(false);
      expect(parsed.error?.flatten().fieldErrors.password).toContain(MENSAGEM_DA_SENHA_COMUM);
    }

    // Com composição válida, a sequência ainda é recusada pelo refinamento.
    const forte = senhaForteSchema.safeParse(sequencia);
    expect(forte.success).toBe(false);
    expect(forte.error?.issues.map((issue) => issue.message)).toContain(MENSAGEM_DA_SENHA_COMUM);
  });
});
