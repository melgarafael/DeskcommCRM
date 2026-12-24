import { describe, expect, it } from "vitest";
import { IDIOMAS_COM_CATALOGO } from "@/lib/i18n/catalogos";
import { IDIOMAS, normalizarIdioma, parseAcceptLanguage } from "@/lib/i18n/idiomas";
import { REGISTRO_DE_IDIOMAS } from "@/lib/i18n/registro";
import uk from "@/lib/i18n/traducoes/uk.json";

/**
 * O ucraniano entra em construção, como o turco (doc de decisão 198): o catálogo
 * `lib/i18n/traducoes/uk.json` existe e é medido, mas não aparece para ninguém,
 * não pesa na carga e não cobra tradução de quem acrescenta frase em português.
 */
describe("o ucraniano está registrado, mas em construção", () => {
  it("o registro o tem como em_construcao, com a tag BCP-47 uk", () => {
    const registro = REGISTRO_DE_IDIOMAS.find((idioma) => idioma.codigo === "uk");
    expect(registro?.nivel).toBe("em_construcao");
    expect(registro?.tagBcp47).toBe("uk");
  });
  it("não é visível: não está em IDIOMAS e não normaliza", () => {
    expect(IDIOMAS).not.toContain("uk");
    expect(normalizarIdioma("uk")).toBe("pt-BR");
  });
  it("o navegador em ucraniano não leva ao ucraniano; o próximo idioma visível vence", () => {
    expect(parseAcceptLanguage("uk-UA,uk;q=0.9")).toBeNull();
    expect(parseAcceptLanguage("uk-UA,uk;q=0.9,es;q=0.5")).toBe("es");
  });
  it("o catálogo não é carregado enquanto estiver em construção", () => {
    expect(IDIOMAS_COM_CATALOGO).not.toContain("uk");
  });
  it("o catálogo inicial traduz os termos de uso diário, sem chave vazia", () => {
    expect(uk["Salvar"]).toBe("Зберегти");
    expect(uk["Devolver ao automático"]).toBe("Повернути до автоматичного режиму");
    for (const [chave, valor] of Object.entries(uk)) {
      expect(valor.trim(), `valor vazio para "${chave}"`).not.toBe("");
    }
  });
});
