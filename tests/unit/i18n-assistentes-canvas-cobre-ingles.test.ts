import { describe, expect, it } from "vitest";

import { TEXTOS_ASSISTENTES_CANVAS } from "@/lib/i18n/assistentes-canvas";
import en from "@/lib/i18n/traducoes/en.json";

/**
 * Toda chave dos assistentes e do Studio visual fala inglês.
 *
 * O guarda de espanhol (`i18n-espanhol-cobre-a-tela`) não olha o inglês, e o
 * #7161 entrou com dezenas de chaves só com `es`: com o painel em inglês a
 * lista do Studio saiu em português. O inglês mora no `en` da própria entrada
 * ou em `traducoes/en.json` — as duas origens que `traduzir` consulta.
 */
describe("assistentes-canvas cobre o inglês", () => {
  it("toda chave tem `en` inline ou entrada em en.json", () => {
    const catalogo: Readonly<Record<string, string>> = en;
    const semIngles = Object.entries(TEXTOS_ASSISTENTES_CANVAS)
      .filter(([chave, entrada]) => !("en" in entrada) && !Object.hasOwn(catalogo, chave))
      .map(([chave]) => chave);
    expect(semIngles).toEqual([]);
  });
});
