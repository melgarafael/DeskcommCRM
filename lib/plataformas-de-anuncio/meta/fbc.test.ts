/**
 * O `fbc` de quem veio pela PÁGINA (#5190).
 *
 * O que se vigia aqui é o que faz um `fbc` deixar de casar na Meta sem erro
 * nenhum: `fbclid` cortado, caixa alterada, e a hora errada no lugar da hora
 * em que o clique foi visto.
 */
import { describe, expect, it } from "vitest";

import {
  CHAVES_DE_COOKIES_DA_META,
  CORTE_ANTIGO_DO_FBCLID,
  fbcAPartirDoFbclid,
  fbcCompativelComFbclid,
  fbcDoCliqueDaPagina,
  fbclidDoFbc,
  fbclidInteiro,
  fbcValido,
  fbpValido,
  normalizarCookiesDoPixel,
  TAMANHO_MAXIMO_DO_FBCLID,
} from "./fbc";

// Formato de um `fbclid` atual da Meta: base64url com `_aem_` no meio.
const FBCLID = "IwZXh0bgNhZW0BMABwZG9mA2FkaWQBqzeTFk07QnVzcm0_aem_sCQGDxQ4J562Tyyhpw7vtg";
const CLIQUE_EM = "2026-11-20T12:00:00.000Z";

describe("fbclidInteiro — identificador de clique não é rótulo", () => {
  it("devolve o valor como chegou, só sem os espaços das pontas", () => {
    expect(fbclidInteiro(`  ${FBCLID} `)).toBe(FBCLID);
  });

  it("preserva maiúsculas e minúsculas: o `fbclid` é sensível à caixa", () => {
    expect(fbclidInteiro("IwAR2F4-dbP0l7Mn1IawQQGC")).toBe("IwAR2F4-dbP0l7Mn1IawQQGC");
  });

  it("aceita inteiro até o teto e RECUSA (não corta) um caractere além", () => {
    const noTeto = "a".repeat(TAMANHO_MAXIMO_DO_FBCLID);
    expect(TAMANHO_MAXIMO_DO_FBCLID).toBe(512);
    expect(fbclidInteiro(noTeto)).toBe(noTeto);
    expect(fbclidInteiro(`${noTeto}a`)).toBeNull();
  });

  it("um `fbclid` de 260 caracteres, comum hoje, atravessa inteiro", () => {
    const longo = `${FBCLID}${"x".repeat(260 - FBCLID.length)}`;
    expect(fbclidInteiro(longo)).toHaveLength(260);
  });

  it.each([
    ["vazio", ""],
    ["só espaços", "   "],
    ["com espaço no meio", "IwAR abc"],
    ["com marcação", "<script>"],
    ["macro que a plataforma não trocou", "{{fbclid}}"],
    ["número", 123],
    ["nulo", null],
    ["indefinido", undefined],
  ])("%s não é `fbclid`", (_caso, valor) => {
    expect(fbclidInteiro(valor)).toBeNull();
  });
});

describe("fbcDoCliqueDaPagina", () => {
  it("monta `fb.1.<hora do clique em ms>.<fbclid>`, com o `fbclid` intacto", () => {
    expect(fbcDoCliqueDaPagina(FBCLID, CLIQUE_EM)).toBe(`fb.1.${Date.parse(CLIQUE_EM)}.${FBCLID}`);
    expect(fbcDoCliqueDaPagina(FBCLID, CLIQUE_EM)).toBe(`fb.1.1795176000000.${FBCLID}`);
  });

  it("a hora é a que foi passada (a do clique), nunca a de agora", () => {
    const fbc = fbcDoCliqueDaPagina(FBCLID, "2026-01-05T08:30:00.000Z")!;
    expect(fbc.split(".")[2]).toBe(String(Date.parse("2026-01-05T08:30:00.000Z")));
  });

  it("`fbclid` com exatamente o corte antigo (200) pode estar cortado: sem `fbc`", () => {
    expect(CORTE_ANTIGO_DO_FBCLID).toBe(200);
    expect(fbcDoCliqueDaPagina("a".repeat(200), CLIQUE_EM)).toBeNull();
    // Um a menos e um a mais não são o corte.
    expect(fbcDoCliqueDaPagina("a".repeat(199), CLIQUE_EM)).not.toBeNull();
    expect(fbcDoCliqueDaPagina("a".repeat(201), CLIQUE_EM)).not.toBeNull();
  });

  it.each([null, undefined, "", "ontem"])("sem hora legível (%s) não inventa data", (vistoEm) => {
    expect(fbcDoCliqueDaPagina(FBCLID, vistoEm)).toBeNull();
  });

  it("sem `fbclid` válido não há `fbc`", () => {
    expect(fbcDoCliqueDaPagina(undefined, CLIQUE_EM)).toBeNull();
    expect(fbcDoCliqueDaPagina("a".repeat(513), CLIQUE_EM)).toBeNull();
  });
});

describe("fbcAPartirDoFbclid — a montagem crua que o formulário já usava", () => {
  it("não muda: `fb.1.<ms>.<fbclid>`", () => {
    expect(fbcAPartirDoFbclid("IwAR-e2e-1", 1_700_000_000_000)).toBe(
      "fb.1.1700000000000.IwAR-e2e-1",
    );
  });
});

describe("cookies do Pixel da Meta (`_fbc` e `_fbp`, #5391)", () => {
  const FBC_VALIDO = `fb.1.1700000000123.${FBCLID}`;
  const FBP_VALIDO = "fb.1.1700000000123.1098115397";

  it("a lista fechada de cookies só contém fbc e fbp", () => {
    expect(CHAVES_DE_COOKIES_DA_META).toEqual(["fbc", "fbp"]);
  });

  it("fbcValido aceita fb.<dígito>.<10 a 13 dígitos>.<fbclid até 512> preservando caixa", () => {
    expect(fbcValido(`  ${FBC_VALIDO} `)).toBe(FBC_VALIDO);
    expect(fbcValido("fb.0.1700000000.IwAR-abc_123.xyz~")).toBe(
      "fb.0.1700000000.IwAR-abc_123.xyz~",
    );
    expect(fbcValido(`fb.2.1700000000123.${"a".repeat(200)}`)).toBe(
      `fb.2.1700000000123.${"a".repeat(200)}`,
    );
    const noTeto = `fb.1.1700000000123.${"A".repeat(TAMANHO_MAXIMO_DO_FBCLID)}`;
    expect(fbcValido(noTeto)).toBe(noTeto);
    // Sufixo opcional da biblioteca de parâmetros (C13) não reduz o teto de 512 do fbclid.
    const noTetoComSufixo8 = `${noTeto}.ABcD_9-z`;
    const noTetoComSufixo2 = `${noTeto}.AB`;
    expect(fbcValido(noTetoComSufixo8)).toBe(noTetoComSufixo8);
    expect(fbcValido(noTetoComSufixo2)).toBe(noTetoComSufixo2);
  });

  it.each([
    ["cauda 513 (nunca corta)", `fb.1.1700000000123.${"a".repeat(513)}`],
    ["fbclid 513 com sufixo de 8", `fb.1.1700000000123.${"a".repeat(513)}.ABcDEFGh`],
    ["fbclid 512 com sufixo de 1", `fb.1.1700000000123.${"a".repeat(512)}.A`],
    ["fbclid 512 com sufixo de 9", `fb.1.1700000000123.${"a".repeat(512)}.ABcDEFGh9`],
    ["fbclid 512 com sufixo fora do alfabeto (+)", `fb.1.1700000000123.${"a".repeat(512)}.ABc+EFGh`],
    ["fbclid 512 com sufixo fora do alfabeto (~)", `fb.1.1700000000123.${"a".repeat(512)}.ABc~EFGh`],
    ["prefixo maiúsculo", `FB.1.1700000000123.${FBCLID}`],
    ["prefixo errado", `fc.1.1700000000123.${FBCLID}`],
    ["subdomínio com 2 dígitos", `fb.10.1700000000123.${FBCLID}`],
    ["timestamp com 9 dígitos", `fb.1.170000000.${FBCLID}`],
    ["timestamp com 14 dígitos", `fb.1.17000000001234.${FBCLID}`],
    ["cauda vazia", "fb.1.1700000000123."],
    ["espaço no meio", "fb.1.1700000000123.IwAR abc"],
    ["marcação HTML", "fb.1.1700000000123.<script>"],
    ["macro não resolvida", "fb.1.1700000000123.{fbclid}"],
    ["vazio", ""],
    ["nulo", null],
    ["número", 123],
  ])("fbcValido recusa %s", (_caso, valor) => {
    expect(fbcValido(valor)).toBeNull();
  });

  it("fbpValido aceita fb.<dígito>.<10 a 13 dígitos>.<números> com sufixo opcional da Meta (2 a 8) sem alterar o valor", () => {
    expect(fbpValido(` ${FBP_VALIDO} `)).toBe(FBP_VALIDO);
    expect(fbpValido("fb.0.1700000000.7788")).toBe("fb.0.1700000000.7788");
    expect(fbpValido(`fb.2.1700000000123.${"9".repeat(30)}`)).toBe(
      `fb.2.1700000000123.${"9".repeat(30)}`,
    );
    // Sufixo da Parameter Builder Library da Meta (C13): 8 chars base64url ou 2 no legado, mantido intacto.
    expect(fbpValido("fb.1.1700000000123.1098115397.ABcD_9-z")).toBe(
      "fb.1.1700000000123.1098115397.ABcD_9-z",
    );
    expect(fbpValido("fb.1.1700000000123.1098115397.AB")).toBe(
      "fb.1.1700000000123.1098115397.AB",
    );
    expect(fbpValido(`fb.2.1700000000123.${"9".repeat(30)}.ABcDEFGh`)).toBe(
      `fb.2.1700000000123.${"9".repeat(30)}.ABcDEFGh`,
    );
  });

  it.each([
    ["cauda não numérica", "fb.1.1700000000123.abc"],
    ["cauda mista", "fb.1.1700000000123.1234a"],
    ["cauda com 31 dígitos (nunca corta)", `fb.1.1700000000123.${"9".repeat(31)}`],
    ["cauda com 31 dígitos e sufixo válido", `fb.1.1700000000123.${"9".repeat(31)}.ABcDEFGh`],
    ["prefixo maiúsculo", "FB.1.1700000000123.1098115397"],
    ["subdomínio com 2 dígitos", "fb.12.1700000000123.1098115397"],
    ["timestamp com 9 dígitos", "fb.1.170000000.1098115397"],
    ["timestamp com 14 dígitos", "fb.1.17000000001234.1098115397"],
    ["cauda vazia", "fb.1.1700000000123."],
    ["ponto final sem sufixo", "fb.1.1700000000123.1098115397."],
    ["sufixo de 1 caractere", "fb.1.1700000000123.1098115397.A"],
    ["sufixo de 9 caracteres", "fb.1.1700000000123.1098115397.ABcDEFGh9"],
    ["sufixo com caractere +", "fb.1.1700000000123.1098115397.ABc+EFGh"],
    ["sufixo com caractere =", "fb.1.1700000000123.1098115397.ABcDEFG="],
    ["sufixo com caractere ~", "fb.1.1700000000123.1098115397.ABc~EFGh"],
    ["cauda com dois pontos extras", "fb.1.1700000000123.1098.ABcDEFGh.xy"],
    ["vazio", ""],
    ["nulo", null],
  ])("fbpValido recusa %s", (_caso, valor) => {
    expect(fbpValido(valor)).toBeNull();
  });

  it("normalizarCookiesDoPixel só projeta fbc e fbp válidos e nunca espalha o resto", () => {
    expect(
      normalizarCookiesDoPixel({
        FBC: ` ${FBC_VALIDO} `,
        fbp: FBP_VALIDO,
        utm_source: "meta",
        fbclid: FBCLID,
        nome: "Pessoa Sintética",
        email: "teste@exemplo.invalid",
      }),
    ).toEqual({
      fbc: FBC_VALIDO,
      fbp: FBP_VALIDO,
    });

    expect(
      normalizarCookiesDoPixel({
        fbc: "invalido",
        fbp: FBP_VALIDO,
      }),
    ).toEqual({ fbp: FBP_VALIDO });

    expect(normalizarCookiesDoPixel({ fbc: "invalido", fbp: "fb.1.1700000000123.abc" })).toEqual(
      {},
    );
    expect(normalizarCookiesDoPixel(null)).toEqual({});
    expect(normalizarCookiesDoPixel(["fbc"])).toEqual({});
  });

  it("chave canônica minúscula vence variação de caixa mesmo quando chega antes", () => {
    expect(
      normalizarCookiesDoPixel({
        fbc: "invalido",
        FBC: FBC_VALIDO,
        fbp: FBP_VALIDO,
        FBP: "invalido",
      }),
    ).toEqual({ fbp: FBP_VALIDO });
  });

  it("fbclidDoFbc extrai tudo após o terceiro ponto, inclusive quando há pontos na cauda", () => {
    expect(fbclidDoFbc(FBC_VALIDO)).toBe(FBCLID);
    expect(fbclidDoFbc("fb.2.1700000000123.IwAR.com.pontos")).toBe("IwAR.com.pontos");
    expect(fbclidDoFbc(`${FBC_VALIDO}.ABcDEFGh`)).toBe(`${FBCLID}.ABcDEFGh`);
    expect(fbclidDoFbc("invalido")).toBeNull();
    expect(fbclidDoFbc(null)).toBeNull();
  });

  it("fbcCompativelComFbclid aceita cauda igual ou com sufixo válido da Meta (2 a 8) e recusa o resto (C10/C13)", () => {
    expect(fbcCompativelComFbclid(FBC_VALIDO, FBCLID)).toBe(true);
    expect(fbcCompativelComFbclid(`${FBC_VALIDO}.ABcD_9-z`, FBCLID)).toBe(true);
    expect(fbcCompativelComFbclid(`${FBC_VALIDO}.AB`, FBCLID)).toBe(true);
    expect(
      fbcCompativelComFbclid("fb.2.1700000000123.IwAR.com.pontos.ABcDEFGh", "IwAR.com.pontos"),
    ).toBe(true);
    const fbclid512 = "A".repeat(TAMANHO_MAXIMO_DO_FBCLID);
    expect(fbcCompativelComFbclid(`fb.1.1700000000123.${fbclid512}.ABcDEFGh`, fbclid512)).toBe(
      true,
    );

    expect(fbcCompativelComFbclid("fb.1.1700000000123.OutroClique.ABcDEFGh", FBCLID)).toBe(false);
    expect(fbcCompativelComFbclid(`${FBC_VALIDO}.A`, FBCLID)).toBe(false);
    expect(fbcCompativelComFbclid(`${FBC_VALIDO}.ABcDEFGh9`, FBCLID)).toBe(false);
    expect(fbcCompativelComFbclid(`${FBC_VALIDO}.AB~CD`, FBCLID)).toBe(false);
    expect(fbcCompativelComFbclid(`${FBC_VALIDO}.AB.CD`, FBCLID)).toBe(false);
    expect(fbcCompativelComFbclid(`${FBC_VALIDO}_extra`, FBCLID)).toBe(false);
    expect(fbcCompativelComFbclid("invalido", FBCLID)).toBe(false);
    expect(fbcCompativelComFbclid(FBC_VALIDO, "")).toBe(false);
  });
});
