import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { varrerChavesDeI18n } from "./helpers/chave-dinamica";

/**
 * A TELA OPERAÇÃO DO DIA FALA INGLÊS.
 *
 * As telas `app/app/operacao` usam `t("...")` em cada frase. Uma chave sem
 * entrada em `lib/i18n/traducoes/en.json` cai no português sem quebrar nada,
 * então o defeito só aparece na tela (o mesmo caso de #6368, coberto para a
 * campanha em `campanha-nova-tem-ingles`). Aqui a varredura lê as chaves da
 * tela do dia (`page.tsx` e o componente) e reprova qualquer uma sem tradução
 * em inglês. As subpáginas de relatórios são outra tela e ficam de fora.
 *
 *     pnpm vitest run tests/unit/operacao-do-dia-tem-ingles.test.ts
 */

const RAIZ = join(__dirname, "..", "..");
const CATALOGO = JSON.parse(
  readFileSync(join(RAIZ, "lib/i18n/traducoes/en.json"), "utf8"),
) as Record<string, string>;

const TELA_DO_DIA = [
  "app/app/operacao/page.tsx",
  "app/app/operacao/_components/OperacaoDoDiaClient.tsx",
  "components/operacao/SecoesDaOperacao.tsx",
];

describe("a tela Operação do dia tem tradução em inglês", () => {
  const varredura = varrerChavesDeI18n(["app/app/operacao", "components/operacao"]);
  const chaves = [...varredura.chaves.entries()]
    .filter(([, locais]) => locais.some((local) => TELA_DO_DIA.some((tela) => local.startsWith(`${tela}:`))))
    .map(([chave]) => chave);

  it("a varredura acha as frases da tela — verde vazio não prova nada", () => {
    expect(chaves.length).toBeGreaterThanOrEqual(10);
  });

  it("toda chave usada em t() na tela tem entrada em en.json", () => {
    const faltam = chaves.filter((chave) => !CATALOGO[chave]?.trim());
    expect(faltam).toEqual([]);
  });
});
