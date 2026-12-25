/**
 * #7073 — o X do toast no celular media 20×20 porque a regra de 44px do
 * `globals.css` perdia de especificidade para a folha do sonner
 * (`[data-sonner-toast][data-styled=true] [data-close-button]`, três atributos).
 *
 * O conserto não cresce o desenho: ele deixa o botão visível do mesmo tamanho e
 * amplia só a área que recebe o toque com `::after`, como o `.ds-alvo-44`.
 *
 * O jsdom não aplica CSS, então este teste lê o fonte — a mesma régua usada por
 * `inbox-toque-e-filtros`. A prova de pixel (elementFromPoint a 8/13 px do
 * botão) é de browser real, fora da suíte.
 */
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const CSS = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");

/** Recorta o bloco `@media (width < 64rem)` que trata do X do sonner. */
function blocoMobileDoSonner(): string {
  const inicio = CSS.indexOf("O X do aviso (sonner)");
  expect(inicio, "comentário do X do sonner não encontrado no globals.css").toBeGreaterThan(-1);
  const media = CSS.indexOf("@media (width < 64rem)", inicio);
  expect(media, "media query móvel do sonner não encontrada").toBeGreaterThan(inicio);
  const abertura = CSS.indexOf("{", media);
  let profundidade = 0;
  for (let i = abertura; i < CSS.length; i += 1) {
    if (CSS[i] === "{") profundidade += 1;
    if (CSS[i] === "}") {
      profundidade -= 1;
      if (profundidade === 0) return CSS.slice(media, i + 1);
    }
  }
  throw new Error("chaves da media query do sonner não fecham");
}

const bloco = blocoMobileDoSonner();

/** Mapa seletor (sem espaço extra) → corpo de cada regra do bloco. */
function regras(): Map<string, string> {
  const mapa = new Map<string, string>();
  const regex = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(bloco)) !== null) {
    const seletores = m[1] ?? "";
    const corpo = m[2] ?? "";
    for (const seletor of seletores.split(",")) {
      mapa.set(seletor.replace(/\s+/g, " ").trim(), corpo);
    }
  }
  return mapa;
}

const REGRAS = regras();

describe("toast no celular: área de toque de 44px sem crescer o desenho (#7073)", () => {
  it("amplia o botão de ação com ::after de 10px por lado", () => {
    const corpo = REGRAS.get("[data-sonner-toast] [data-button]::after");
    expect(corpo, "regra do botão de ação ausente").toBeDefined();
    expect(corpo).toContain('content: ""');
    expect(corpo).toContain("position: absolute");
    expect(corpo).toContain("inset: -10px");
  });

  it("ampla o X com inset -13px (caixa de conteúdo de 18px + borda de 1px)", () => {
    const corpo = REGRAS.get("[data-sonner-toast] [data-close-button]::after");
    expect(corpo, "regra do X ausente").toBeDefined();
    expect(corpo).toContain("inset: -13px");
  });

  it("não volta a declarar width/height no botão (a regra de dois atributos perdia para o sonner)", () => {
    expect(bloco).not.toMatch(/\[data-close-button\]\s*\{[^}]*(?:width|height):/);
    expect(bloco).not.toContain("2.75rem");
  });

  it("mantém a ampliação restrita ao celular (<64rem)", () => {
    // O bloco inteiro está dentro da media query: se alguém mover as regras
    // para fora, o cursor no desktop ganha uma área invisível de 44px.
    expect(bloco.startsWith("@media (width < 64rem)")).toBe(true);
  });
});
