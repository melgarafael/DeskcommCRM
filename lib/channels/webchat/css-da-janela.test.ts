import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));

import { PROPRIEDADES_VISUAIS, validarCssPersonalizado } from "@/lib/branding/css-personalizado";

import { folhaDaJanela, PROPRIEDADES_DA_JANELA } from "./css-da-janela";
import { ESTILO_DO_AVISO, montarJanela, type EntradaDaJanela } from "./janela-html";

/**
 * Fixadas no `.aviso` por `ESTILO_DO_AVISO`: a folha do cliente pode usá-las, mas não no aviso.
 * Fixar no aviso não cobre o VIZINHO: uma propriedade aplicada ao lado (letra enorme com
 * `line-height: 0`) derrama letras por cima dele. Quem garante o aviso contra o vizinho é a camada
 * própria (`position` + `z-index`), testada abaixo.
 */
const FIXADAS_NO_AVISO = [
  "background-color",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
  "border-radius",
  "border-style",
  "border-top-left-radius",
  "border-top-right-radius",
  "color",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "line-height",
  "text-transform",
];

/** Fixadas pelo atalho: `border-radius: 0 !important` vale para os quatro cantos. */
const PELO_ATALHO: Record<string, string> = {
  "border-top-left-radius": "border-radius",
  "border-top-right-radius": "border-radius",
  "border-bottom-left-radius": "border-radius",
  "border-bottom-right-radius": "border-radius",
};

/**
 * O valor fixado é o que a janela já tem sem CSS do cliente (o `.aviso` e o `body` do `ESTILO`
 * base, e o padrão do navegador onde o base não diz nada). Sem folha, o aviso fica igual ao da main.
 */
const VALOR_SEM_FOLHA: Record<string, string> = {
  color: "var(--suave)",
  "background-color": "var(--fundo)",
  "font-family": 'system-ui, -apple-system, "Segoe UI", sans-serif',
  "font-size": ".75rem",
  "line-height": "normal",
  "letter-spacing": "normal",
  "text-transform": "none",
  "font-weight": "400",
  "font-style": "normal",
  "border-style": "none",
  "border-radius": "0",
};

/** Não mudam a leitura do aviso, nem nele nem num vizinho: nem a cor, nem o tamanho, nem a área pintada. */
const INOFENSIVAS_AO_AVISO = [
  "border-bottom-color",
  "border-color",
  "border-left-color",
  "border-right-color",
  "border-top-color",
  "text-align",
];

const ENTRADA: EntradaDaJanela = {
  chave: "wck_teste",
  marca: {
    nome: "Loja",
    logoUrl: null,
    accent: "#506d48",
    accentFg: "#ffffff",
    origens: { nome: "padrao", cor: "padrao" },
  },
  config: {},
  controlador: { razaoSocial: "Loja Ltda", politicaUrl: null },
  origens: [],
};

describe("CSS da janela: o aviso de privacidade continua legível", () => {
  it("a lista da janela é exatamente fixadas + inofensivas (propriedade nova reprova até ser classificada)", () => {
    expect([...PROPRIEDADES_DA_JANELA].sort()).toEqual(
      [...FIXADAS_NO_AVISO, ...INOFENSIVAS_AO_AVISO].sort(),
    );
  });

  it("a lista da janela só estreita a de /admin/marca", () => {
    for (const propriedade of PROPRIEDADES_DA_JANELA) {
      expect(PROPRIEDADES_VISUAIS.has(propriedade), propriedade).toBe(true);
    }
  });

  it("toda propriedade fixada está no estilo do aviso, com !important", () => {
    for (const propriedade of FIXADAS_NO_AVISO) {
      const declarada = PELO_ATALHO[propriedade] ?? propriedade;
      expect(ESTILO_DO_AVISO, propriedade).toMatch(new RegExp(`(^|[\\s;{])${declarada}:[^;]*!important`));
    }
  });

  it("sem CSS do cliente, o estilo fixo não muda o aviso: cada valor é o que a janela já usa", () => {
    for (const [propriedade, valor] of Object.entries(VALOR_SEM_FOLHA)) {
      expect(ESTILO_DO_AVISO, propriedade).toContain(`${propriedade}: ${valor} !important`);
    }
    const declaradas = [...ESTILO_DO_AVISO.matchAll(/([a-z-]+):[^;]*!important/g)].map((m) => m[1]);
    expect(declaradas.filter((p) => p !== "position" && p !== "z-index").sort()).toEqual(
      Object.keys(VALOR_SEM_FOLHA).sort(),
    );
  });

  it("o fundo do aviso não muda de forma: cantos e borda fixados", async () => {
    // Com cantos redondos, o fundo opaco vira elipse e as letras dos cantos caem no fundo do vizinho.
    expect(await folhaDaJanela(".passo, .rodape { background-color: #4b5563 } .aviso { border-radius: 50% }")).not.toBeNull();
    expect(ESTILO_DO_AVISO).toMatch(/(^|[\s;{])border-radius:\s*0\s*!important/);
    expect(ESTILO_DO_AVISO).toMatch(/(^|[\s;{])border-style:\s*none\s*!important/);
  });

  it("o aviso tem camada própria, acima de todo vizinho não posicionado", () => {
    expect(ESTILO_DO_AVISO).toMatch(/(^|[\s;{])position:\s*relative\s*!important/);
    expect(ESTILO_DO_AVISO).toMatch(/(^|[\s;{])z-index:\s*[1-9][0-9]*\s*!important/);
  });

  it("nenhum vizinho sobe para a camada do aviso: a janela recusa position e z-index", async () => {
    expect(PROPRIEDADES_DA_JANELA.has("position")).toBe(false);
    expect(PROPRIEDADES_DA_JANELA.has("z-index")).toBe(false);
    expect(await folhaDaJanela(".botao { position: relative }")).toBeNull();
    expect(await folhaDaJanela(".botao { z-index: 2 }")).toBeNull();
  });

  it("com o CSS hostil num vizinho, a janela leva a camada do aviso depois dele", async () => {
    // A folha é aceita: letra enorme e line-height 0 são propriedades da lista. Quem protege o
    // aviso não é o validador, é a camada.
    const hostil =
      ".botao { font-size: 30rem; line-height: 0; color: #ffffff; font-weight: 900 } " +
      ".entrada { font-size: 30rem; line-height: 0; font-weight: 900 }";
    const folha = await folhaDaJanela(hostil);
    expect(folha).not.toBeNull();
    const html = montarJanela({ ...ENTRADA, folha }).html;
    const posicaoDaCamada = html.indexOf(`<style>${ESTILO_DO_AVISO}</style>`);
    expect(posicaoDaCamada).toBeGreaterThan(html.indexOf("30rem"));
  });

  it.each([
    ".aviso { box-shadow: inset 0 0 0 100px #4b5563 }",
    ".passo { text-decoration: line-through 1.5em #ffffff }",
    ".rodape { text-decoration-line: underline }",
    ".aviso { text-underline-offset: -1em }",
    ".mensagens { outline-width: 3rem }",
    ".mensagens { outline-style: solid }",
    ".mensagens { outline-color: #ffffff }",
    ".cabecalho { border-width: 40rem }",
  ])("a janela recusa %s", async (css) => {
    expect(await folhaDaJanela(css)).toBeNull();
  });

  it("o CSS de /admin/marca não muda: a mesma sombra segue aceita lá", () => {
    expect(validarCssPersonalizado(".card { box-shadow: 0 1px 2px #000000 }").erro).toBeNull();
  });

  it("o estilo do aviso vem depois da folha do cliente, e está lá mesmo sem folha", async () => {
    const folha = await folhaDaJanela(".aviso { color: #fefefe }");
    expect(folha).not.toBeNull();
    const comFolha = montarJanela({ ...ENTRADA, folha }).html;
    expect(comFolha.indexOf(ESTILO_DO_AVISO)).toBeGreaterThan(comFolha.indexOf("#fefefe"));
    expect(montarJanela(ENTRADA).html).toContain(`<style>${ESTILO_DO_AVISO}</style>`);
  });
});
