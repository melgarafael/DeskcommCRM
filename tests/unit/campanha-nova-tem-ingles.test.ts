import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { varrerChavesDeI18n } from "./helpers/chave-dinamica";

/**
 * A TELA NOVA CAMPANHA FALA INGLÊS.
 *
 * A tela `app/app/campaigns/new/_client.tsx` usa `t("...")` em cada frase. O
 * catálogo em inglês é a reserva de quem escolhe English, e uma chave ausente
 * cai no português sem quebrar nada — por isso o defeito do #6368 só apareceu
 * na tela. Aqui a varredura lê as chaves que a tela usa e reprova qualquer uma
 * sem entrada em `lib/i18n/traducoes/en.json`.
 *
 *     pnpm vitest run tests/unit/campanha-nova-tem-ingles.test.ts
 */

const RAIZ = join(__dirname, "..", "..");
const CATALOGO = JSON.parse(
  readFileSync(join(RAIZ, "lib/i18n/traducoes/en.json"), "utf8"),
) as Record<string, string>;

describe("a tela Nova campanha tem tradução em inglês", () => {
  const varredura = varrerChavesDeI18n(["app/app/campaigns/new"]);
  const chaves = [...varredura.chaves.keys()];

  it("a varredura acha as frases da tela — verde vazio não prova nada", () => {
    expect(chaves.length).toBeGreaterThanOrEqual(60);
  });

  it("toda chave usada em t() na tela tem entrada em en.json", () => {
    const faltam = chaves.filter((chave) => !CATALOGO[chave]?.trim());
    expect(faltam).toEqual([]);
  });
});
