import { describe, expect, it } from "vitest";

import { linhasDoTexto, trechosDaLinha } from "./markdown-simples";

const puro = (texto: string) => [{ texto, negrito: false, italico: false }];

describe("trechosDaLinha", () => {
  it("negrito e itálico viram estilo, sem os símbolos", () => {
    expect(trechosDaLinha("a **b** c *d* e _f_")).toEqual([
      { texto: "a ", negrito: false, italico: false },
      { texto: "b", negrito: true, italico: false },
      { texto: " c ", negrito: false, italico: false },
      { texto: "d", negrito: false, italico: true },
      { texto: " e ", negrito: false, italico: false },
      { texto: "f", negrito: false, italico: true },
    ]);
  });

  it("itálico dentro do negrito", () => {
    expect(trechosDaLinha("**a *b***")).toEqual([
      { texto: "a ", negrito: true, italico: false },
      { texto: "b", negrito: true, italico: true },
    ]);
  });

  it.each(["____/____/______", "5 * 3 * 2", "nome_do_campo", "R$ 10,00 (*)", "** solto", "2*3*4", "a __ b"])(
    "texto puro sai como estava: %s",
    (texto) => expect(trechosDaLinha(texto)).toEqual(puro(texto)),
  );
});

describe("linhasDoTexto", () => {
  it("lista com marcador, lista numerada, título e linha vazia", () => {
    expect(linhasDoTexto("# T\n- um\n2. dois\n\nfim").map((l) => [l.tipo, l.marcador])).toEqual([
      ["titulo", null],
      ["item", "•"],
      ["item", "2."],
      ["texto", null],
      ["texto", null],
    ]);
  });

  it("número no começo da frase não vira lista", () => {
    expect(linhasDoTexto("2026 foi bom")[0]!.tipo).toBe("texto");
    expect(linhasDoTexto("-10% à vista")[0]!.tipo).toBe("texto");
  });
});
