import { describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/**
 * Texto do usuário passa por `t()` (motivo livre do follow-up, nome de etapa).
 * Um nome de propriedade interna não pode voltar o protótipo ou uma função:
 * objeto na tela derruba o React (#31) com «Something went wrong».
 */
const SALVAR: Partial<Record<Idioma, string>> = {
  "pt-BR": "Salvar",
  es: "Guardar",
  en: "Save",
  fr: "Enregistrer",
  uk: "Зберегти",
};

describe.each(Object.keys(SALVAR) as Idioma[])("traduzir em %s", (idioma) => {
  it.each(["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"])(
    "%s volta o próprio texto, como string",
    (texto) => {
      expect(traduzir(texto, idioma)).toBe(texto);
    },
  );

  it("uma chave normal continua traduzida", () => {
    expect(traduzir("Salvar", idioma)).toBe(SALVAR[idioma]);
  });
});
