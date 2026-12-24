import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));

import { PROPRIEDADES_VISUAIS, validarCssPersonalizado } from "@/lib/branding/css-personalizado";

import { erroDoCssDaJanela, folhaDaJanela, PROPRIEDADES_DA_JANELA } from "./css-da-janela";
import { ESTILO_DO_AVISO, montarJanela, type EntradaDaJanela } from "./janela-html";

/**
 * A lista FECHADA, item a item. Só entra propriedade que não mexe na métrica do texto: fonte (família
 * e peso inclusive) e espaçamento mudam a altura da linha, e o aviso tem de continuar visível enquanto
 * o visitante digita a primeira mensagem. Acrescentar aqui exige decidir isso de novo, e medir.
 */
const LISTA_DA_JANELA = [
  "color",
  "background-color",
  "border-color",
  "border-radius",
];

/** Fixadas no `.aviso` por `ESTILO_DO_AVISO`: a folha do cliente pode usá-las, mas não no aviso. */
const FIXADAS_NO_AVISO = [
  "background-color",
  "border-radius",
  "color",
];

/**
 * O valor fixado é o que a janela já tem sem CSS do cliente (o `.aviso` e o `body` do `ESTILO`
 * base, e o padrão do navegador onde o base não diz nada). Sem folha, o aviso fica igual ao da main.
 */
const VALOR_SEM_FOLHA: Record<string, string> = {
  color: "var(--suave)",
  "background-color": "var(--fundo)",
  "border-style": "none",
  "border-radius": "0",
};

/** Não mudam a leitura do aviso: a cor da borda de um vizinho não cobre nem desloca nada. */
const INOFENSIVAS_AO_AVISO = ["border-color"];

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
  it("a lista da janela é fechada: item a item, nenhuma adição", () => {
    expect([...PROPRIEDADES_DA_JANELA]).toEqual(LISTA_DA_JANELA);
  });

  it("a ajuda da tela de Conexões lista as mesmas propriedades", () => {
    const tela = readFileSync(join(process.cwd(), "components/connections/CanalChatClient.tsx"), "utf-8");
    expect(tela).toContain(`const PROPRIEDADES_DA_JANELA_NA_AJUDA = "${LISTA_DA_JANELA.join(", ")}";`);
  });

  it("toda propriedade da lista é fixada no aviso ou inofensiva a ele", () => {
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

  it("sem CSS do cliente, o estilo fixo não muda o aviso: cada valor é o que a janela já usa", () => {
    for (const [propriedade, valor] of Object.entries(VALOR_SEM_FOLHA)) {
      expect(ESTILO_DO_AVISO, propriedade).toContain(`${propriedade}: ${valor} !important`);
    }
    const declaradas = [...ESTILO_DO_AVISO.matchAll(/([a-z-]+):[^;]*!important/g)].map((m) => m[1]);
    expect(declaradas.filter((p) => p !== "position" && p !== "z-index").sort()).toEqual(
      Object.keys(VALOR_SEM_FOLHA).sort(),
    );
  });

  it("o aviso fica com cantos e borda fixos", () => {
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

  it.each([
    ".botao { font-size: 1.5rem }",
    ".botao { line-height: 2 }",
    ".entrada { font-size: 1.5rem }",
    ".entrada { line-height: 2 }",
  ])("regressão: a janela recusa tamanho de letra e altura de linha (%s)", async (css) => {
    expect(await erroDoCssDaJanela(css)).not.toBeNull();
    expect(await folhaDaJanela(css)).toBeNull();
  });

  it.each([
    ".botao { font-family: cursive }",
    ".botao { font-weight: 900 }",
    ".botao { font-style: italic }",
    ".entrada { font-family: cursive }",
  ])("regressão: a janela recusa fonte, que muda a altura da linha (%s)", async (css) => {
    expect(await erroDoCssDaJanela(css)).not.toBeNull();
    expect(await folhaDaJanela(css)).toBeNull();
  });

  it.each([
    ".rodape { border-style: solid }",
    ".botao { border-style: solid }",
    ".rodape { border: 3px solid #000000 }",
    ".botao { border: 3px solid #000000 }",
  ])("regressão: a janela recusa estilo de borda (%s)", async (css) => {
    expect(await erroDoCssDaJanela(css)).not.toBeNull();
    expect(await folhaDaJanela(css)).toBeNull();
  });

  it("a janela aceita cores e cantos", async () => {
    const css = ".rodape { color: #111111; background-color: #eeeeee; border-color: #cccccc; border-radius: 8px }";
    expect(await erroDoCssDaJanela(css)).toBeNull();
    expect(await folhaDaJanela(css)).not.toBeNull();
  });

  it.each([
    ".botao { box-shadow: 0 1px 2px #000000 }",
    ".botao { text-decoration: underline }",
    ".rodape { text-decoration-line: underline }",
    ".botao { text-underline-offset: 2px }",
    ".mensagens { outline-width: 1px }",
    ".mensagens { outline-style: solid }",
    ".mensagens { outline-color: #ffffff }",
    ".cabecalho { border-width: 1px }",
    ".botao { letter-spacing: 1px }",
    ".botao { word-spacing: 1px }",
    ".rodape { text-align: right }",
    ".msg-atendente { text-transform: uppercase }",
    ".botao { border-top-color: #ffffff }",
    ".botao { border-top-left-radius: 50% }",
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
