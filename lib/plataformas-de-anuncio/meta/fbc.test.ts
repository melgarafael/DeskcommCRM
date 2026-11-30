/**
 * O `fbc` de quem veio pela PÁGINA (#5190).
 *
 * O que se vigia aqui é o que faz um `fbc` deixar de casar na Meta sem erro
 * nenhum: `fbclid` cortado, caixa alterada, e a hora errada no lugar da hora
 * em que o clique foi visto.
 */
import { describe, expect, it } from "vitest";

import {
  CORTE_ANTIGO_DO_FBCLID,
  fbcAPartirDoFbclid,
  fbcDoCliqueDaPagina,
  fbclidInteiro,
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
