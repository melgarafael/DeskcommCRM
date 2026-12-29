/**
 * A leitura das cores da tela para o módulo conectado. jsdom não resolve `var()` nem `color-mix()`:
 * aqui vale a conversão e a recusa; a leitura de ponta a ponta é provada no navegador por
 * `tests/e2e/modulo-recebe-cores.spec.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { corComputadaEmHex, lerTemaDaTela, ORIGEM_DOS_TOKENS } from "./tema-da-tela";

describe("corComputadaEmHex", () => {
  it.each([
    ["color(srgb 1 0.5 0)", "#ff8000"],
    ["color(srgb 0.0941176 0.490196 0.701961 / 1)", "#187db3"],
    ["color(srgb 1.2 -0.1 5e-7)", "#ff0000"], // fora da gama: apara
    ["rgb(24, 125, 179)", "#187db3"],
    ["rgba(0, 0, 0, 0.5)", "#808080"], // translúcida: composta sobre o fundo branco
  ])("%s vira %s", (valor, hex) => {
    expect(corComputadaEmHex(valor, "#ffffff")).toBe(hex);
  });

  it.each([
    "",
    "rgba(0, 0, 0, 0)",
    "color(srgb 0 0 0 / 0)",
    "color(srgb none 0 0)",
    "oklch(0.5 0.1 200)",
    "url(https://x/y.png)",
    "#187db3; } body { x: y",
  ])("%j não passa", (valor) => {
    expect(corComputadaEmHex(valor, "#ffffff")).toBeNull();
  });

  it("translúcida sem fundo conhecido não passa", () => {
    expect(corComputadaEmHex("rgba(0, 0, 0, 0.5)", null)).toBeNull();
  });
});

describe("lerTemaDaTela", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("data-theme");
  });

  function computar(raio: string, cor: (i: number) => string) {
    let i = 0;
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () => ({ backgroundColor: cor(i++), borderTopLeftRadius: raio }) as CSSStyleDeclaration,
    );
  }

  it("devolve o tema e os doze valores, e não deixa nada na página", () => {
    document.documentElement.dataset.theme = "dark";
    computar("10px", (i) => `color(srgb ${i / 20} 0 0)`);
    const lugar = document.createElement("div");
    const lido = lerTemaDaTela(lugar);
    expect(lido?.theme).toBe("dark");
    expect(Object.keys(lido?.tokens ?? {}).sort()).toEqual(Object.keys(ORIGEM_DOS_TOKENS).sort());
    expect(lido?.tokens.radius).toBe("10px");
    expect(lugar.childElementCount).toBe(0);
  });

  it("um valor que não se resolve derruba o conjunto inteiro", () => {
    computar("10px", (i) => (i === 9 ? "rgba(0, 0, 0, 0)" : "rgb(1, 2, 3)"));
    expect(lerTemaDaTela(document.createElement("div"))).toBeNull();
    computar("50%", () => "rgb(1, 2, 3)");
    expect(lerTemaDaTela(document.createElement("div"))).toBeNull();
  });
});
