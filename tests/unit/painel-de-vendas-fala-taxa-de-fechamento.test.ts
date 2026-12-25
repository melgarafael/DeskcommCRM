import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import { NAV_CATALOG } from "@/lib/navigation/catalogo";

// O cartão do Painel de vendas chama a conta de "Taxa de fechamento" (ganhos ÷ fechados),
// para não ser confundida com a conversão do funil. O texto ao redor tem de falar igual.
describe("Painel de vendas — uma palavra por conta", () => {
  it("o subtítulo da página não chama o número de conversão", () => {
    const pagina = fs.readFileSync(path.join(process.cwd(), "app/app/vendas/page.tsx"), "utf8");
    expect(pagina).toContain("taxa de fechamento");
    expect(pagina).not.toMatch(/convers[ãa]o/i);
  });

  it("a descrição no hub e no ⌘K não chama o número de conversão", () => {
    const destino = NAV_CATALOG.find((d) => d.href === "/app/vendas");
    expect(destino?.description).toContain("taxa de fechamento");
    expect(destino?.description).not.toMatch(/convers[ãa]o/i);
  });

  it.each([
    ["en", "close rate"],
    ["es", "tasa de cierre"],
    ["fr", "taux de conclusion"],
  ] as const)("em %s, o subtítulo e a descrição do menu saem traduzidos", (idioma, taxa) => {
    const pagina = fs.readFileSync(path.join(process.cwd(), "app/app/vendas/page.tsx"), "utf8");
    const subtitulo = /t\("(Quanto você vendeu[^"]+)"\)/.exec(pagina)?.[1] ?? "";
    const descricao = NAV_CATALOG.find((d) => d.href === "/app/vendas")?.description ?? "";
    expect(traduzir(subtitulo, idioma)).toContain(taxa);
    expect(traduzir(descricao, idioma)).toContain(taxa);
  });

  // "Taxa de ganho" é a conta do Google Ads (ganhos ÷ atribuídos, com os abertos): outra conta,
  // outro nome. Se as duas voltarem a ter a mesma tradução, o leitor confunde os dois números.
  it.each(["es", "en", "fr"] as const)("em %s, 'Taxa de fechamento' e 'Taxa de ganho' não têm a mesma tradução", (idioma) => {
    expect(traduzir("Taxa de fechamento", idioma)).not.toBe(traduzir("Taxa de ganho", idioma));
  });

  // Os catálogos de uk, tr e zh-CN são arquivos: frase que não está lá aparece em português.
  const catalogo = (codigo: string): Record<string, string> =>
    JSON.parse(fs.readFileSync(path.join(process.cwd(), `lib/i18n/traducoes/${codigo}.json`), "utf8"));
  const SUBTITULO =
    "Quanto você vendeu, quantas vendas, o ticket médio e a taxa de fechamento — os negócios ganhos no funil.";
  const DESCRICAO = "Quanto você vendeu, o ticket médio e a taxa de fechamento, com o gráfico do período.";

  it("em uk, as três frases existem, o nome não repete o de outra taxa e as antigas saíram", () => {
    const uk = catalogo("uk");
    for (const chave of ["Taxa de fechamento", SUBTITULO, DESCRICAO]) expect(uk[chave], chave).toBeTruthy();
    expect(uk["Taxa de fechamento"]).not.toBe(uk["Taxa de ganho"]);
    expect(uk["Taxa de fechamento"]).not.toBe(uk["Taxa de conversão"]);
    expect(Object.keys(uk).filter((k) => /ticket médio e a conversão/.test(k))).toEqual([]);
  });

  it.each(["tr", "zh-CN"])("em %s, 'Taxa de fechamento' existe e não repete o nome de outra taxa", (codigo) => {
    const c = catalogo(codigo);
    expect(c["Taxa de fechamento"]).toBeTruthy();
    for (const outra of ["Taxa de ganho", "Taxa de conversão"]) {
      if (c[outra]) expect(c["Taxa de fechamento"]).not.toBe(c[outra]);
    }
  });
});
