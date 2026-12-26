/**
 * As cores que o módulo conectado recebe: conversão, promessa dos nomes, contraste e o exemplo que a
 * documentação manda copiar. jsdom não resolve `var()` nem `color-mix()`; a leitura de ponta a ponta
 * é provada no navegador por `tests/e2e/modulo-recebe-cores.spec.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { TEMPLATES } from "@/lib/aparencia/catalogo";
import { razaoDeContraste } from "@/lib/branding/contraste";

import { corComputadaEmHex, lerTemaDaTela, ORIGEM_DOS_TOKENS } from "./tema-da-tela";

const ler = (caminho: string) => readFileSync(join(process.cwd(), caminho), "utf8");
const GUIA = ".agents/skills/deskcomm-extensao/references";
const CSS = ler("app/globals.css");

/** As declarações do bloco `seletor { … }` de `texto`, com os `var()` já seguidos. */
function bloco(texto: string, seletor: string): Record<string, string> {
  const inicio = texto.indexOf(`\n${seletor} {`);
  expect(inicio, `bloco ${seletor}`).toBeGreaterThan(-1);
  const corpo = texto.slice(inicio, texto.indexOf("\n}", inicio)).replace(/\/\*[\s\S]*?\*\//g, "");
  const cru = Object.fromEntries(
    [...corpo.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]),
  );
  const seguir = (v: string): string => {
    const alvo = /^var\((--[a-z0-9-]+)\)$/.exec(v)?.[1];
    return alvo && cru[alvo] ? seguir(cru[alvo]) : v;
  };
  return Object.fromEntries(Object.entries(cru).map(([k, v]) => [k, seguir(v)]));
}

const claro = bloco(CSS, ":root");
const escuro = bloco(CSS, '[data-theme="dark"]');

/** A promessa pública, escrita à mão: tirar ou renomear um nome quebra módulo de terceiro. */
const PROMETIDOS = [
  "accent",
  "accent_text",
  "background",
  "border",
  "error",
  "radius",
  "success",
  "surface",
  "surface_elevated",
  "text",
  "text_muted",
  "warning",
];

describe("os nomes prometidos", () => {
  it("são estes doze", () => {
    expect(Object.keys(ORIGEM_DOS_TOKENS).sort()).toEqual(PROMETIDOS);
  });

  it.each(Object.entries(ORIGEM_DOS_TOKENS))("%s vem de %s, que existe no globals.css", (nome, token) => {
    expect(claro[token], `${token} no claro`).toBeTruthy();
    if (nome !== "radius") expect(escuro[token], `${token} no escuro`).toBeTruthy();
  });
});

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
    expect(Object.keys(lido?.tokens ?? {}).sort()).toEqual(PROMETIDOS);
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

describe("contraste das combinações documentadas", () => {
  for (const t of TEMPLATES) {
    for (const modo of ["claro", "escuro"] as const) {
      it(`${t.nome} · ${modo}: os estados são legíveis como texto sobre a superfície`, () => {
        const tokens = modo === "claro" ? claro : escuro;
        for (const nome of ["success", "warning", "error"] as const) {
          const tinta = tokens[ORIGEM_DOS_TOKENS[nome]]!;
          expect(razaoDeContraste(tinta, t.cores[modo].superficie), nome).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }
});

describe("a ajuda para quem constrói", () => {
  const guia = ler(`${GUIA}/cores-no-modulo.md`);
  const pagina = ler(`${GUIA}/pagina-com-as-cores-do-crm.html`);
  const variavel = (nome: string) => `--crm-${nome.replaceAll("_", "-")}`;

  it.each(PROMETIDOS)("%s está na tabela, na mensagem de exemplo e na página pronta", (nome) => {
    expect(guia).toContain(`| \`${nome}\` |`);
    expect(guia).toContain(`"${nome}": "`);
    expect(pagina).toContain(`"${nome}"`);
    expect(pagina).toContain(`var(${variavel(nome)})`);
  });

  it("a reserva da página é a paleta de fábrica do CRM, nos dois temas", () => {
    const recuada = pagina.replaceAll("\n      ", "\n");
    const reservaClara = bloco(recuada, ":root");
    const reservaEscura = bloco(recuada, ':root[data-theme="dark"]');
    for (const [nome, token] of Object.entries(ORIGEM_DOS_TOKENS)) {
      expect(reservaClara[variavel(nome)], `${nome} claro`).toBe(claro[token]);
      if (nome !== "radius") expect(reservaEscura[variavel(nome)], `${nome} escuro`).toBe(escuro[token]);
    }
  });
});
