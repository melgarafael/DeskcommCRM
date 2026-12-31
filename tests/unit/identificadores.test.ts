/**
 * Os vetores da régua da Meta para nome e e-mail (#5391, fatia 2).
 *
 * Este arquivo trava, em valor conhecido, a semântica de `normalizarNome` e
 * `normalizarEmail` do módulo único (`lib/plataformas-de-anuncio/
 * identificadores.ts`, #5495, entrado na `main` em `8111b3170f`). A cópia que
 * morava em `lib/conversoes/identificadores-do-envio.ts` virou `import` quando
 * o módulo entrou — está feito no #5494 — para o repo não ficar com duas
 * réguas. Os vetores abaixo são os mesmos do teste do #5495, mais os hashes que
 * a página da Meta publica.
 */
import { describe, expect, it } from "vitest";

import {
  identificadorEmHash,
  normalizarEmail,
  normalizarNome,
  sha256Hex,
} from "@/lib/plataformas-de-anuncio/identificadores";

describe("nome (`fn`/`ln`): a régua do identificadorEmHash, vetores travados", () => {
  it("minúsculas, sem pontuação, UM espaço só entre as palavras", () => {
    expect(normalizarNome("  Maria  ")).toBe("maria");
    expect(normalizarNome("Souza   Lima")).toBe("souza lima");
    expect(normalizarNome("D'Ávila")).toBe("dávila");
    expect(normalizarNome("Maria-Clara")).toBe("mariaclara");
    expect(normalizarNome("Jr.")).toBe("jr");
  });

  it("os acentos FICAM: a página pede UTF-8, não a-z", () => {
    expect(normalizarNome("JOSÉ")).toBe("josé");
    expect(normalizarNome("Conceição")).toBe("conceição");
    // O vetor que a régua antiga quebrava: `José` virava `jose`, e o hash não
    // casava com o que a Meta calculou do mesmo contato.
    expect(sha256Hex(normalizarNome("José")!)).toBe(
      "d994e1d001886fe5b45b1267bd1fa2b752ac50742579bd3dad7b2a2aa0ed6866",
    );
  });

  it("sobrenome composto guarda o espaço entre as palavras", () => {
    expect(normalizarNome("de Souza Lima")).toBe("de souza lima");
    expect(sha256Hex(normalizarNome("de Souza Lima")!)).toBe(
      "e62fb6ac8faced33b88bfcf2b6c63f37d2898c345c9a24c033506509471a53bf",
    );
  });

  it("a mesma letra acentuada escrita de dois jeitos dá o mesmo valor", () => {
    // `é` pré-composto (NFC) e `e` + acento combinante (NFD) são textos
    // diferentes e hashes diferentes; o NFC da régua junta os dois.
    expect(normalizarNome("Jose\u0301")).toBe(normalizarNome("José"));
    expect(sha256Hex(normalizarNome("Jose\u0301")!)).toBe(
      sha256Hex(normalizarNome("José")!),
    );
  });

  it("só pontuação, ou nada, não vira identificador", () => {
    expect(normalizarNome("...")).toBeNull();
    expect(normalizarNome("")).toBeNull();
    expect(normalizarNome("   ")).toBeNull();
    expect(normalizarNome(null)).toBeNull();
    expect(normalizarNome(42)).toBeNull();
  });

  it("o hash do nome preparado é o valor publicado pelo #5495", () => {
    // sha256("maria") — mesmo vetor de `identificadorEmHash("fn", " Maria ")`
    // no teste do #5495.
    expect(sha256Hex(normalizarNome(" Maria ")!)).toBe(
      "94aec9fbed989ece189a7e172c9cf41669050495152bc4c1dbf2a38d7fd85627",
    );
    expect(identificadorEmHash("fn", " Maria ")).toBe(
      "94aec9fbed989ece189a7e172c9cf41669050495152bc4c1dbf2a38d7fd85627",
    );
  });

  it("`fn`/`ln` do transporte saem pelo módulo: acento e espaço preservados", () => {
    // O caso que o revisor apontou no #5494 (30/11): `José` tem de sair como o
    // hash de `josé`, e `de Souza Lima` como o de `de souza lima`.
    expect(identificadorEmHash("fn", "José")).toBe(
      "d994e1d001886fe5b45b1267bd1fa2b752ac50742579bd3dad7b2a2aa0ed6866",
    );
    expect(identificadorEmHash("ln", "de Souza Lima")).toBe(
      "e62fb6ac8faced33b88bfcf2b6c63f37d2898c345c9a24c033506509471a53bf",
    );
    // A régua antiga (tira acento e espaço) fica proibida: hash diferente.
    expect(identificadorEmHash("fn", "José")).not.toBe(sha256Hex("jose"));
    expect(identificadorEmHash("ln", "de Souza Lima")).not.toBe(
      sha256Hex("desouzalima"),
    );
  });
});

describe("e-mail (`em`): o torto devolve ausente, vetores travados", () => {
  it("apara e põe em minúsculas", () => {
    expect(normalizarEmail("  Maria.Souza@Exemplo.COM.br ")).toBe(
      "maria.souza@exemplo.com.br",
    );
  });

  it("é a régua da Meta: os pontos e o `+` do Gmail ficam", () => {
    expect(normalizarEmail("Maria.Souza+Promo@Gmail.com")).toBe(
      "maria.souza+promo@gmail.com",
    );
  });

  it("o exemplo da página da Meta dá o hash que ela publica", () => {
    expect(sha256Hex(normalizarEmail(" John_Smith@gmail.com ")!)).toBe(
      "62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f",
    );
    expect(identificadorEmHash("em", " John_Smith@gmail.com ")).toBe(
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
    expect(normalizarEmail(valor)).toBeNull();
    expect(identificadorEmHash("em", valor)).toBeNull();
  });
});
