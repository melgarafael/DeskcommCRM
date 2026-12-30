import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { IDIOMAS, normalizarIdioma } from "@/lib/i18n/idiomas";

const RAIZ = process.cwd();
const script = readFileSync(path.join(RAIZ, "scripts/bootstrap-owner.ts"), "utf8");

describe("o bootstrap grava os idiomas que o registro serve (#7103)", () => {
  it("o APP_LOCALE vem do registro via normalizarIdioma, não de uma lista à mão", () => {
    expect(script).toContain('from "@/lib/i18n/idiomas"');
    expect(script).toMatch(/const APP_LOCALE = normalizarIdioma\(/);
    // A lista à mão envelhecia calada: en e fr viraram idiomas de telas
    // principais e o bootstrap seguia criando organização em português. Um
    // idioma novo do registro tem de chegar ao bootstrap no mesmo commit em
    // que entra no seletor — só o registro garante isso.
    expect(script).not.toContain("IDIOMAS_SERVIDOS");
  });

  it("todo idioma visível é gravado como está — en, fr e uk inclusive", () => {
    for (const idioma of IDIOMAS) {
      expect(normalizarIdioma(idioma)).toBe(idioma);
    }

    for (const idioma of ["en", "fr", "uk"]) {
      expect(IDIOMAS).toContain(idioma);
    }
  });

  it("valor desconhecido fecha no padrão sem derrubar a instalação", () => {
    expect(normalizarIdioma("tlh")).toBe("pt-BR");
    expect(normalizarIdioma("")).toBe("pt-BR");
    expect(normalizarIdioma(undefined)).toBe("pt-BR");
  });
});
