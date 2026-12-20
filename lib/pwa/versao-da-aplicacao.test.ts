import { describe, expect, it } from "vitest";

import { ehErroDeChunk, ehVersaoDeRelease, haVersaoNova } from "./versao-da-aplicacao";

describe("ehVersaoDeRelease", () => {
  it.each(["1.2.3", "10.0.45", "1.2.3-rc.1", "2.0.0-beta"])("%s é de release", (versao) => {
    expect(ehVersaoDeRelease(versao)).toBe(true);
  });

  it.each([
    "desconhecido",
    "dev",
    "",
    "1.2",
    "v1.2.3",
    "1.2.3.4",
    "abc1234",
    " 1.2.3",
    null,
    undefined,
    123,
  ])("%s não é de release", (versao) => {
    expect(ehVersaoDeRelease(versao)).toBe(false);
  });
});

describe("haVersaoNova", () => {
  it("versões iguais: não há", () => {
    expect(haVersaoNova("1.2.3", "1.2.3")).toBe(false);
  });

  it("versão diferente (mais nova): há", () => {
    expect(haVersaoNova("1.2.3", "1.2.4")).toBe(true);
  });

  it("versão diferente (mais antiga, rollback): há — o código da aba também ficou sem par", () => {
    expect(haVersaoNova("1.2.4", "1.2.3")).toBe(true);
  });

  it("qualquer das duas fora de release: não há", () => {
    expect(haVersaoNova("desconhecido", "1.2.3")).toBe(false);
    expect(haVersaoNova("1.2.3", "desconhecido")).toBe(false);
    expect(haVersaoNova("", "1.2.3")).toBe(false);
    expect(haVersaoNova("1.2.3", undefined)).toBe(false);
  });
});

describe("ehErroDeChunk", () => {
  it("reconhece o ChunkLoadError pelo nome", () => {
    const erro = new Error("falhou");
    erro.name = "ChunkLoadError";
    expect(ehErroDeChunk(erro)).toBe(true);
  });

  it("reconhece as mensagens dos navegadores para o pedaço que sumiu", () => {
    expect(ehErroDeChunk(new Error("Loading chunk 123 failed."))).toBe(true);
    expect(ehErroDeChunk(new Error("Loading CSS chunk app-layout failed."))).toBe(true);
    expect(
      ehErroDeChunk(new TypeError("Failed to fetch dynamically imported module: https://x/a.js")),
    ).toBe(true);
    expect(ehErroDeChunk(new TypeError("Importing a module script failed."))).toBe(true);
    // Firefox
    expect(
      ehErroDeChunk(new TypeError("error loading dynamically imported module: https://x/a.js")),
    ).toBe(true);
    // Turbopack
    expect(ehErroDeChunk(new Error("Failed to load chunk /_next/static/chunks/a.js"))).toBe(true);
  });

  it("não confunde com outros erros nem com valores que não são erro", () => {
    expect(ehErroDeChunk(new Error("Network request failed"))).toBe(false);
    expect(ehErroDeChunk(new TypeError("x is not a function"))).toBe(false);
    expect(ehErroDeChunk("Loading chunk 1 failed")).toBe(false);
    expect(ehErroDeChunk(null)).toBe(false);
    expect(ehErroDeChunk(undefined)).toBe(false);
  });
});
