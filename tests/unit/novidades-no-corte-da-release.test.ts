import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { parseFragmento } from "@/lib/release/fragmento";
import { DEFAULT_APP_NAME } from "@/lib/branding";
import { NAV_CATALOG } from "@/lib/navigation/catalogo";
import { lerArquivoDeNovidades } from "@/lib/novidades/tipos";

/**
 * As novidades viajam no MESMO commit do CHANGELOG: o corte grava
 * `lib/novidades/novidades.json` e o workflow o inclui no `git add`. Se o
 * arquivo ficasse de fora, a imagem sairia com a versão nova e as novidades da
 * antiga — e ninguém veria o modal da atualização que acabou de instalar.
 */
const RAIZ = process.cwd();
const ARQUIVO = "lib/novidades/novidades.json";

describe("as novidades chegam à imagem junto com o CHANGELOG", () => {
  it("o commit do PR de release inclui o arquivo de novidades", () => {
    const yml = fs.readFileSync(path.join(RAIZ, ".github/workflows/release.yml"), "utf8");
    const adds = yml.split("\n").filter((l) => /^\s*git add\b/.test(l));
    expect(adds.length, "o git add do PR de release sumiu").toBeGreaterThan(0);
    expect(
      adds.some((l) => l.includes("CHANGELOG.md") && l.includes(ARQUIVO)),
      adds.join("\n"),
    ).toBe(true);
  });

  it("o arquivo versionado existe e passa pelo schema", () => {
    const cru = JSON.parse(fs.readFileSync(path.join(RAIZ, ARQUIVO), "utf8")) as unknown;
    expect(() => lerArquivoDeNovidades(cru)).not.toThrow();
  });

  it("toda `tela` declarada num fragmento existe no menu, e nenhuma frase cita o produto", () => {
    // O gate de forma (`fragmentos-de-release`) não importa o catálogo, para
    // continuar sendo cerca. Quem confere a EXISTÊNCIA da rota é este teste e o
    // CLI de corte, ambos com o conjunto de `NAV_CATALOG`.
    const conferencias = {
      telasConhecidas: new Set<string>(NAV_CATALOG.map((d) => d.href)),
      nomeDoProduto: DEFAULT_APP_NAME.replace(/crm$/i, ""),
    };
    const dir = path.join(RAIZ, ".changes");
    const arquivos = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
    for (const arquivo of arquivos) {
      const texto = fs.readFileSync(path.join(dir, arquivo), "utf8");
      expect(() => parseFragmento(arquivo, texto, conferencias), arquivo).not.toThrow();
    }
  });
});
