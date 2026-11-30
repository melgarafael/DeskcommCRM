/**
 * Os vetores da régua da Meta para nome e e-mail (#5391, fatia 2).
 *
 * Este arquivo trava, em valor conhecido, a semântica de `normalizarNome` e
 * `normalizarEmail` do #5495 (fatia 1) — lida em `lib/plataformas-de-anuncio/
 * identificadores.ts` no head `515e69ed4` (:94-96 e-mail, :110-118 nome, com o
 * `texto()` NFC+aparado de :38-41). O módulo do #5495 ainda NÃO está na `main`,
 * então a cópia mora em `lib/conversoes/identificadores-do-envio.ts`
 * (`normalizarNomeDaMeta` / `normalizarEmailDaMeta`). Quando o #5495 entrar,
 * essas duas funções viram `import` do módulo dele — está declarado no corpo do
 * #5494 — para o repo não ficar com duas réguas. Os vetores abaixo são os mesmos
 * do teste do #5495 (`identificadores.test.ts`, blocos "nome e sobrenome" e
 * "e-mail"), mais os hashes que a página da Meta publica.
 */
import { describe, expect, it } from "vitest";

import {
  hashDoValor,
  normalizarEmailDaMeta,
  normalizarNomeDaMeta,
} from "@/lib/conversoes/identificadores-do-envio";

describe("nome (`fn`/`ln`): a régua do identificadorEmHash, vetores travados", () => {
  it("minúsculas, sem pontuação, UM espaço só entre as palavras", () => {
    expect(normalizarNomeDaMeta("  Maria  ")).toBe("maria");
    expect(normalizarNomeDaMeta("Souza   Lima")).toBe("souza lima");
    expect(normalizarNomeDaMeta("D'Ávila")).toBe("dávila");
    expect(normalizarNomeDaMeta("Maria-Clara")).toBe("mariaclara");
    expect(normalizarNomeDaMeta("Jr.")).toBe("jr");
  });

  it("os acentos FICAM: a página pede UTF-8, não a-z", () => {
    expect(normalizarNomeDaMeta("JOSÉ")).toBe("josé");
    expect(normalizarNomeDaMeta("Conceição")).toBe("conceição");
    // O vetor que a régua antiga quebrava: `José` virava `jose`, e o hash não
    // casava com o que a Meta calculou do mesmo contato.
    expect(hashDoValor(normalizarNomeDaMeta("José")!)).toBe(
      "d994e1d001886fe5b45b1267bd1fa2b752ac50742579bd3dad7b2a2aa0ed6866",
    );
  });

  it("sobrenome composto guarda o espaço entre as palavras", () => {
    expect(normalizarNomeDaMeta("de Souza Lima")).toBe("de souza lima");
    expect(hashDoValor(normalizarNomeDaMeta("de Souza Lima")!)).toBe(
      "e62fb6ac8faced33b88bfcf2b6c63f37d2898c345c9a24c033506509471a53bf",
    );
  });

  it("a mesma letra acentuada escrita de dois jeitos dá o mesmo valor", () => {
    // `é` pré-composto (NFC) e `e` + acento combinante (NFD) são textos
    // diferentes e hashes diferentes; o NFC da régua junta os dois.
    expect(normalizarNomeDaMeta("José")).toBe(normalizarNomeDaMeta("José"));
    expect(hashDoValor(normalizarNomeDaMeta("José")!)).toBe(
      hashDoValor(normalizarNomeDaMeta("José")!),
    );
  });

  it("só pontuação, ou nada, não vira identificador", () => {
    expect(normalizarNomeDaMeta("...")).toBeNull();
    expect(normalizarNomeDaMeta("")).toBeNull();
    expect(normalizarNomeDaMeta("   ")).toBeNull();
    expect(normalizarNomeDaMeta(null)).toBeNull();
    expect(normalizarNomeDaMeta(42)).toBeNull();
  });

  it("o hash do nome preparado é o valor publicado pelo #5495", () => {
    // sha256("maria") — mesmo vetor de `identificadorEmHash("fn", " Maria ")`
    // no teste do #5495, bloco "nome e sobrenome".
    expect(hashDoValor(normalizarNomeDaMeta(" Maria ")!)).toBe(
      "94aec9fbed989ece189a7e172c9cf41669050495152bc4c1dbf2a38d7fd85627",
    );
  });
});

describe("e-mail (`em`): o torto devolve ausente, vetores travados", () => {
  it("apara e põe em minúsculas", () => {
    expect(normalizarEmailDaMeta("  Maria.Souza@Exemplo.COM.br ")).toBe(
      "maria.souza@exemplo.com.br",
    );
  });

  it("é a régua da Meta: os pontos e o `+` do Gmail ficam", () => {
    expect(normalizarEmailDaMeta("Maria.Souza+Promo@Gmail.com")).toBe(
      "maria.souza+promo@gmail.com",
    );
  });

  it("o exemplo da página da Meta dá o hash que ela publica", () => {
    expect(hashDoValor(normalizarEmailDaMeta(" John_Smith@gmail.com ")!)).toBe(
      "62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f",
    );
  });

  it.each([
    "sem-arroba.com",
    "a@b",
    "maria@maria",
    "duas palavras@exemplo.com",
    "@exemplo.com",
    "",
    "   ",
    null,
    42,
  ])("o que não tem forma de e-mail (%s) não vira identificador", (valor) => {
    expect(normalizarEmailDaMeta(valor)).toBeNull();
  });
});
