import { describe, expect, it } from "vitest";

import { TEXTOS_ASSISTENTES_CANVAS } from "@/lib/i18n/assistentes-canvas";
import { traduzir } from "@/lib/i18n/dicionario";

/**
 * Toda chave dos assistentes e do Studio visual fala inglês.
 *
 * O guarda de espanhol (`i18n-espanhol-cobre-a-tela`) não olha o inglês, e o
 * #7161 entrou com dezenas de chaves só com `es`: com o painel em inglês a
 * lista do Studio saiu em português. A pergunta vai ao resolvedor da tela
 * (`traduzir`), não ao objeto de origem: o `DICIONARIO` mescla estas chaves e
 * uma sobrescrita posterior sem `en` levaria a tela de volta ao português.
 */
describe("assistentes-canvas cobre o inglês", () => {
  it("toda chave sai traduzida em inglês pelo resolvedor da tela", () => {
    const semIngles = Object.keys(TEXTOS_ASSISTENTES_CANVAS).filter((chave) => traduzir(chave, "en") === chave);
    expect(semIngles).toEqual([]);
  });
});
