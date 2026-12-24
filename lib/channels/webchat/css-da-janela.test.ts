import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));

import { PROPRIEDADES_VISUAIS, validarCssPersonalizado } from "@/lib/branding/css-personalizado";

import { folhaDaJanela, PROPRIEDADES_DA_JANELA } from "./css-da-janela";
import { ESTILO_DO_AVISO, montarJanela, type EntradaDaJanela } from "./janela-html";

/** Fixadas no `.aviso` por `ESTILO_DO_AVISO`: a folha do cliente pode usá-las, mas não no aviso. */
const FIXADAS_NO_AVISO = [
  "background-color",
  "color",
  "font-family",
  "font-size",
  "letter-spacing",
  "line-height",
  "text-transform",
];

/** Não mudam a leitura do aviso: nem a cor, nem o tamanho, nem pintam por cima dele. */
const INOFENSIVAS_AO_AVISO = [
  "border-bottom-color",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
  "border-color",
  "border-left-color",
  "border-radius",
  "border-right-color",
  "border-style",
  "border-top-color",
  "border-top-left-radius",
  "border-top-right-radius",
  "font-style",
  "font-weight",
  "text-align",
];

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
      expect(ESTILO_DO_AVISO, propriedade).toMatch(new RegExp(`(^|[\\s;{])${propriedade}:[^;]*!important`));
    }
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
    const entrada: EntradaDaJanela = {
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
    const folha = await folhaDaJanela(".aviso { color: #fefefe }");
    expect(folha).not.toBeNull();
    const comFolha = montarJanela({ ...entrada, folha }).html;
    expect(comFolha.indexOf(ESTILO_DO_AVISO)).toBeGreaterThan(comFolha.indexOf("#fefefe"));
    expect(montarJanela(entrada).html).toContain(`<style>${ESTILO_DO_AVISO}</style>`);
  });
});
