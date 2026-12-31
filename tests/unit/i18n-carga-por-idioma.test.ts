import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { IDIOMAS_COM_CATALOGO } from "@/lib/i18n/catalogos";
import { CATALOGOS_EMBUTIDOS } from "@/lib/i18n/catalogos-embutidos";
import { traduzir } from "@/lib/i18n/dicionario";
import { emTodoIdioma, FRASES_DE_TODO_IDIOMA, fraseNoIdioma } from "@/lib/i18n/em-todo-idioma";
import { IDIOMAS } from "@/lib/i18n/idiomas";

/**
 * Cada navegador baixa só o catálogo do idioma que usa.
 *
 * O servidor lê todos, já carregados. No navegador `#catalogos-embutidos` é
 * vazio e `carregarCatalogo` traz um por vez. Aqui se prova a regra nos dois.
 */
const ler = (arquivo: string) => readFileSync(join(process.cwd(), arquivo), "utf8");

/** O leitor como o navegador o recebe: sem nenhum catálogo embutido. */
async function leitorDoNavegador() {
  vi.resetModules();
  vi.doMock("#catalogos-embutidos", () => ({ CATALOGOS_EMBUTIDOS: {} }));
  return import("@/lib/i18n/catalogos");
}

afterEach(() => {
  vi.doUnmock("#catalogos-embutidos");
  vi.resetModules();
});

describe("no servidor", () => {
  it("todo idioma com catálogo já nasce carregado", () => {
    expect(Object.keys(CATALOGOS_EMBUTIDOS).sort()).toEqual([...IDIOMAS_COM_CATALOGO].sort());
  });
});

describe("no navegador", () => {
  it("o package.json troca os embutidos pelo arquivo vazio", () => {
    expect(JSON.parse(ler("package.json")).imports["#catalogos-embutidos"]).toEqual({
      browser: "./lib/i18n/catalogos-embutidos.navegador.ts",
      default: "./lib/i18n/catalogos-embutidos.ts",
    });
    expect(ler("lib/i18n/catalogos-embutidos.navegador.ts")).toMatch(
      /CATALOGOS_EMBUTIDOS[^=]*= \{\};/,
    );
  });

  it("o leitor só importa catálogo por import(), um arquivo por idioma", () => {
    expect(ler("lib/i18n/catalogos.ts")).not.toMatch(/\bfrom\s*["'][^"']*traducoes\//);
  });

  it("carrega só o idioma pedido, e os outros seguem de fora", async () => {
    const leitor = await leitorDoNavegador();
    expect(leitor.catalogoPronto("pt-BR")).toBe(true);
    expect(leitor.catalogoPronto("en")).toBe(false);
    expect(leitor.entradaDoCatalogo("en", "Roteiro principal")).toBeUndefined();

    await leitor.carregarCatalogo("en");

    expect(leitor.catalogoPronto("en")).toBe(true);
    expect(leitor.entradaDoCatalogo("en", "Roteiro principal")).toBe("Main script");
    expect(leitor.catalogoPronto("pt-PT")).toBe(false);
  });

  it("catálogo que não chega não derruba a tela, e o pedido não se repete em laço", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.doMock("@/lib/i18n/traducoes/en.json", () => {
      throw new Error("rede");
    });
    try {
      const leitor = await leitorDoNavegador();
      const pedido = leitor.carregarCatalogo("en");
      await expect(pedido).resolves.toBeUndefined();
      expect(leitor.catalogoPronto("en")).toBe(false);
      // A MESMA promessa: `use()` suspenderia de novo a cada promessa nova.
      expect(leitor.carregarCatalogo("en")).toBe(pedido);
      expect(erro).toHaveBeenCalled();
    } finally {
      vi.doUnmock("@/lib/i18n/traducoes/en.json");
      erro.mockRestore();
    }
  });
});

describe("as frases reconhecidas em todo idioma", () => {
  it.each(FRASES_DE_TODO_IDIOMA)("%s: a cópia é igual à do dicionário e do catálogo", (frase) => {
    for (const idioma of IDIOMAS) {
      expect(fraseNoIdioma(frase, idioma), idioma).toBe(traduzir(frase, idioma));
    }
  });

  it("devolve uma grafia por idioma servido", () => {
    expect(emTodoIdioma("Roteiro principal")).toHaveLength(IDIOMAS.length);
    expect(emTodoIdioma("Roteiro principal")).toContain("Main script");
  });
});
