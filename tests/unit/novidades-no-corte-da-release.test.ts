import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { NAV_CATALOG } from "@/lib/navigation/catalogo";
import { conferenciasDoApp } from "@/lib/release/conferencias-do-app";
import { FragmentoInvalido, parseFragmento } from "@/lib/release/fragmento";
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
    const conferencias = conferenciasDoApp();
    const dir = path.join(RAIZ, ".changes");
    const arquivos = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
    for (const arquivo of arquivos) {
      const texto = fs.readFileSync(path.join(dir, arquivo), "utf8");
      expect(() => parseFragmento(arquivo, texto, conferencias), arquivo).not.toThrow();
    }
  });

  // Caso SINTÉTICO, exigido pela regra de `fragmentos-de-release.test.ts`: com
  // `.changes/` vazio o caso acima não exercita validação nenhuma, e um gate que
  // só reprova quando alguém já acertou não é gate. Aqui o catálogo é o real.
  it("com o catálogo real, uma `tela` inexistente reprova e uma real passa", () => {
    const conferencias = conferenciasDoApp();
    const frag = (tela: string) =>
      parseFragmento(
        "x.md",
        [
          "---",
          "impacto: capacidade_nova",
          "secao: adicionado",
          "titulo: Um titulo",
          "novidade: Agora dá para filtrar as conversas por etiqueta",
          `tela: ${tela}`,
          "---",
          "",
          "Corpo.",
        ].join("\n"),
        conferencias,
      );

    const real = NAV_CATALOG[0]?.href;
    expect(real, "o catálogo de navegação está vazio").toBeTruthy();
    expect(frag(real!).novidade?.tela).toBe(real);

    expect(() => frag("/app/rota-que-nao-existe-no-menu")).toThrow(FragmentoInvalido);
    expect(() => frag("/app/rota-que-nao-existe-no-menu")).toThrow(
      /não está no catálogo de navegação/,
    );
  });

  it("conferenciasDoApp entrega as rotas do menu e o nome do produto sem o `CRM`", () => {
    const { telasConhecidas, nomeDoProduto } = conferenciasDoApp();
    expect(telasConhecidas?.size).toBe(new Set(NAV_CATALOG.map((d) => d.href)).size);
    expect(nomeDoProduto).toBe("Deskcomm");
  });

  // O arquivo versionado hoje está vazio, então um teste que só o percorre passa
  // sem exercitar nada. Este vale a partir do primeiro corte que o preencher: a
  // `tela` de cada item precisa estar no menu, ou o link do modal é um beco.
  /** As telas de itens que o menu não tem, com a versão da release de cada uma. */
  const telasForaDoCatalogo = (arquivo: ReturnType<typeof lerArquivoDeNovidades>): string[] => {
    const telas = new Set<string>(NAV_CATALOG.map((d) => d.href));
    return arquivo.releases.flatMap((r) =>
      r.itens.filter((i) => !telas.has(i.tela)).map((i) => `${r.versao}: ${i.tela}`),
    );
  };

  it("toda `tela` de lib/novidades/novidades.json existe no catálogo de navegação", () => {
    const cru = JSON.parse(fs.readFileSync(path.join(RAIZ, ARQUIVO), "utf8")) as unknown;
    expect(telasForaDoCatalogo(lerArquivoDeNovidades(cru))).toEqual([]);
  });

  it("a conferência do acervo está viva: pega uma tela fora do menu num arquivo que não está vazio", () => {
    const real = NAV_CATALOG[0]!.href;
    const arquivo = lerArquivoDeNovidades({
      formato: 1,
      releases: [
        {
          versao: "1.2.0",
          data: "2026-12-10",
          itens: [
            { texto: "Uma novidade de teste qualquer", tela: real },
            { texto: "Outra novidade de teste qualquer", tela: "/app/rota-que-nao-existe-no-menu" },
          ],
        },
      ],
    });
    expect(telasForaDoCatalogo(arquivo)).toEqual(["1.2.0: /app/rota-que-nao-existe-no-menu"]);
  });
});
