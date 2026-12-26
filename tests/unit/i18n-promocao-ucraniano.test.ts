import { describe, expect, it } from "vitest";

import { entradaDoCatalogo, IDIOMAS_COM_CATALOGO } from "@/lib/i18n/catalogos";
import { localeDeData, tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMAS, normalizarIdioma, parseAcceptLanguage } from "@/lib/i18n/idiomas";
import { REGISTRO_DE_IDIOMAS } from "@/lib/i18n/registro";
import uk from "@/lib/i18n/traducoes/uk.json";

/** O ucraniano aparece com o catálogo e o formato de data servidos. */
describe("ucraniano promovido às telas principais", () => {
  it("aparece no seletor, normaliza e segue Accept-Language", () => {
    expect(IDIOMAS).toContain("uk");
    expect(normalizarIdioma("uk")).toBe("uk");
    expect(parseAcceptLanguage("uk-UA,uk;q=0.9,es;q=0.5")).toBe("uk");
    expect(REGISTRO_DE_IDIOMAS.find((i) => i.codigo === "uk")?.nivel).toBe("telas_principais");
  });
  it("carrega o catálogo e mantém o português como reserva", () => {
    expect(IDIOMAS_COM_CATALOGO).toContain("uk");
    expect(entradaDoCatalogo("uk", "Salvar")).toBe("Зберегти");
    expect(traduzir("frase sem entrada no catálogo ucraniano", "uk")).toBe(
      "frase sem entrada no catálogo ucraniano",
    );
  });
  it("escreve data e número no formato ucraniano", () => {
    expect(localeDeData("uk").code).toBe("uk");
    expect(tagDeIdioma("uk")).toBe("uk");
  });
  it("não tem valor vazio", () => {
    for (const [chave, valor] of Object.entries(uk)) {
      expect(valor.trim(), `valor vazio para "${chave}"`).not.toBe("");
    }
  });
  // `lib/escalacao/resposta-whatsapp-ao-caso.ts` só reconhece os dois comandos
  // em português: traduzido, o texto ensina uma palavra que não faz nada.
  it("mantém os comandos RESPONDER e PERGUNTAR como o sistema os lê", () => {
    for (const [chave, valor] of Object.entries(uk)) {
      for (const comando of ["RESPONDER", "PERGUNTAR"]) {
        if (new RegExp(`\\b${comando}\\b`).test(chave)) expect(valor, chave).toContain(comando);
      }
    }
  });
});

describe("o motor fala ucraniano por inteiro", () => {
  it("junta nomes de ferramenta com a conjunção ucraniana", async () => {
    const { conjuncaoDeFerramentas } = await import("@/lib/agent-engine/agent/idioma-do-turno");
    expect(conjuncaoDeFerramentas("uk")).toBe(" або ");
    expect(conjuncaoDeFerramentas("es")).toBe(" o ");
    expect(conjuncaoDeFerramentas("pt-BR")).toBe(" ou ");
  });
});
