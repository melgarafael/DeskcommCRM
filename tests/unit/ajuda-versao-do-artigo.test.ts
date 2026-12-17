import { describe, expect, it } from "vitest";

import {
  ARTIGOS_DE_AJUDA,
  BLOCOS_DE_AJUDA,
  artigosSemVersao,
  numerosDaVersao,
  rotuloDaVersao,
  type ItemDeAjuda,
} from "@/lib/ajuda/hub";

/**
 * A VERSÃO DO ARTIGO DE AJUDA — leitura e CATRACA (#3567, F4).
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * O hub não dizia a que versão cada artigo pertencia. Quem estava na v1.90 lia
 * um artigo escrito para a v1.97 e seguia um caminho que não existia na tela
 * dele — "afirmar o que não conferi", do lado de quem lê.
 *
 * ─── O que este arquivo prova, e o que ele NÃO prova ───────────────────────
 *
 * Prova a LEITURA da versão (com as tolerâncias medidas) e a CATRACA (nenhum
 * artigo existe sem versão legível). Não prova o rótulo na tela: isso é
 * `ajuda-avisa-versao-do-artigo.test.tsx`, que monta o componente.
 *
 * ─── Por que a catraca testa a lista REAL, e não uma sintética ─────────────
 *
 * É a lista real que vai para a tela. Um teste com três artigos de mentira
 * continuaria verde no dia em que alguém acrescentasse o quarto sem `desde`.
 * Aqui, artigo novo entra na conta no commit em que é escrito, sem ninguém
 * precisar lembrar deste arquivo.
 */

describe("leitura da versão do artigo", () => {
  it("tolera o `v` da tag e lê o rótulo sem ele", () => {
    expect(numerosDaVersao("v1.97.0")).toEqual([1, 97, 0]);
    expect(rotuloDaVersao(" v1.97.0 ")).toBe("1.97.0");
  });

  it("versão incompleta e sufixo de pré-release/construtor são legíveis", () => {
    expect(numerosDaVersao("1.90")).toEqual([1, 90]);
    expect(numerosDaVersao("1.93.0-rc.1")).toEqual([1, 93, 0]);
    expect(numerosDaVersao("1.97.0+jmpo.1")).toEqual([1, 97, 0]);
  });

  it.each([
    ["SHA de instalação fora de release", "abc1234"],
    ["texto qualquer", "depois"],
    ["vazio", ""],
    ["nulo", null],
    ["indefinido", undefined],
  ])("%s NÃO é versão legível", (_caso, valor) => {
    expect(numerosDaVersao(valor)).toBeNull();
  });
});

describe("a catraca: nenhum artigo existe sem a marca de versão", () => {
  it("todo artigo do hub declara uma versão legível", () => {
    expect(ARTIGOS_DE_AJUDA.length).toBeGreaterThan(0);
    expect(artigosSemVersao(ARTIGOS_DE_AJUDA)).toEqual([]);
    // A lista plana é a mesma coisa que os blocos: se alguém criar um bloco e
    // não o ligar em `ARTIGOS_DE_AJUDA`, a catraca estaria medindo menos do que
    // a tela mostra.
    expect(ARTIGOS_DE_AJUDA).toHaveLength(
      BLOCOS_DE_AJUDA.reduce((total, bloco) => total + bloco.itens.length, 0),
    );
  });

  it("⭐ apagar a marca de um artigo REPROVA — o teste morde", () => {
    // A prova da catraca não pode ser "hoje está tudo marcado": ela tem de
    // acusar quem apagar uma marca. O `as unknown as` é de propósito — é o
    // caminho que o tipo não barra (dado montado à mão, JSON, `as ItemDeAjuda[]`).
    const primeiro = ARTIGOS_DE_AJUDA[0]!;
    const semMarca: Record<string, unknown> = { ...primeiro };
    delete semMarca.desde;
    const lista = [semMarca as unknown as ItemDeAjuda, ...ARTIGOS_DE_AJUDA.slice(1)];

    expect(artigosSemVersao(lista)).toEqual([primeiro.texto]);
  });

  it("versão que não é versão conta como marca ausente", () => {
    const comTexto = [{ ...ARTIGOS_DE_AJUDA[0]!, desde: "quando der" }];

    expect(artigosSemVersao(comTexto)).toEqual([ARTIGOS_DE_AJUDA[0]!.texto]);
  });
});
