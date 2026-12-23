import { describe, expect, it } from "vitest";

import { entradaDoCatalogo, IDIOMAS_COM_CATALOGO } from "@/lib/i18n/catalogos";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMAS, normalizarIdioma, parseAcceptLanguage } from "@/lib/i18n/idiomas";
import { REGISTRO_DE_IDIOMAS } from "@/lib/i18n/registro";

/** O inglês só aparece quando o catálogo e os formatos de data estão servidos. */
describe("inglês promovido às telas principais", () => {
  it("aparece no seletor, normaliza e segue Accept-Language", () => {
    expect(IDIOMAS).toContain("en");
    expect(normalizarIdioma("en")).toBe("en");
    expect(parseAcceptLanguage("en-US,en;q=0.9")).toBe("en");
    expect(parseAcceptLanguage("en-US,en;q=0.9,es;q=0.8")).toBe("en");
    expect(REGISTRO_DE_IDIOMAS.find((idioma) => idioma.codigo === "en")?.nivel).toBe(
      "telas_principais",
    );
  });

  it("carrega tradução inglesa e mantém fallback legível para português", () => {
    expect(IDIOMAS_COM_CATALOGO).toContain("en");
    expect(entradaDoCatalogo("en", "Assumir")).toBe("Take over");
    expect(traduzir("Assumir", "en")).toBe("Take over");
    expect(traduzir("frase sem entrada no catálogo inglês", "en")).toBe(
      "frase sem entrada no catálogo inglês",
    );
  });
});
