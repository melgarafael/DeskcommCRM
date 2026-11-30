import { describe, expect, it } from "vitest";

import { LAYOUT_NODE_HEIGHT, LAYOUT_NODE_WIDTH } from "./auto-layout";
import {
  MAX_ZOOM_DO_ENQUADRAMENTO,
  PAINEL_DE_ZOOM,
  centroDoRetangulo,
  faixaDoPainelDeZoom,
  pontoComoRetangulo,
  posicaoInicialDoNo,
  retanguloDoPrimeiroNo,
  seSobrepoem,
  type Tela,
} from "./posicao-inicial-do-no";

/**
 * #5464 — o primeiro nó de um fluxo novo não pode nascer sob o painel de zoom.
 *
 * A régua é a do DEDO, não a do estilo: dois retângulos (o cartão e a faixa do
 * painel) e a pergunta "o toque no meio do cartão cai no cartão?". O painel fica
 * em `z-index: 5`, então onde as duas caixas se cruzam quem recebe o toque é
 * ele. As medidas vêm do CSS do repo (`globals.css`, `pointer: coarse`: 44 px
 * por botão) e do layout do nó (`auto-layout.ts`: 224 × 64).
 *
 * Alturas usadas: a 375 px o `PublishBar` quebra em três linhas e o canvas fica
 * entre ~300 e ~450 px de altura útil; a varredura cobre essa faixa e as
 * vizinhas, porque a altura depende do nome do fluxo e da quebra dos botões.
 */
const LARGURA_DO_CELULAR = 375;
const ALTURAS_DO_CANVAS = [260, 300, 360, 420, 450, 520, 640, 900];

function tela(altura: number, largura = LARGURA_DO_CELULAR): Tela {
  return { largura, altura };
}

describe("#5464 o primeiro nó nasce fora da faixa do painel de zoom", () => {
  it("o enquadramento a 2x punha o cartão sob o painel — é o defeito medido", () => {
    // `maxZoom: 2` é o padrão do XYFlow, e é o que o canvas usava: enquadrar um
    // nó só o amplia até 312 px de largura, com a borda esquerda em x≈31. Em
    // tela curta a faixa do painel sobe e o cartão entra nela.
    const comDefeito = [300, 360, 420].map((altura) => {
      const t = tela(altura);
      return seSobrepoem(retanguloDoPrimeiroNo(t, { maxZoom: 2 }), faixaDoPainelDeZoom(t));
    });
    expect(comDefeito, "o layout antigo (2x) tem de cruzar o painel — senão este teste não mede nada").toContain(true);
  });

  it("com o teto de 1:1 o cartão não toca a faixa do painel em nenhuma altura de tela de celular", () => {
    for (const largura of [360, 375, 390, 414]) {
      for (const altura of ALTURAS_DO_CANVAS) {
        const t = tela(altura, largura);
        const cartao = retanguloDoPrimeiroNo(t);
        const painel = faixaDoPainelDeZoom(t);
        expect(
          seSobrepoem(cartao, painel),
          `${largura}×${altura}: cartão ${JSON.stringify(cartao)} cruza o painel ${JSON.stringify(painel)}`,
        ).toBe(false);
        // O nó continua inteiro dentro do canvas: sair pela borda seria trocar
        // um defeito por outro.
        expect(cartao.x).toBeGreaterThanOrEqual(0);
        expect(cartao.y).toBeGreaterThanOrEqual(0);
        expect(cartao.x + cartao.width).toBeLessThanOrEqual(largura);
        expect(cartao.y + cartao.height).toBeLessThanOrEqual(altura);
      }
    }
  });

  it("o toque no meio do cartão acerta o cartão, e não o painel", () => {
    for (const altura of ALTURAS_DO_CANVAS) {
      const t = tela(altura);
      const cartao = retanguloDoPrimeiroNo(t);
      const dedo = pontoComoRetangulo(centroDoRetangulo(cartao));
      expect(seSobrepoem(dedo, cartao), `altura ${altura}: o dedo cai fora do cartão`).toBe(true);
      expect(seSobrepoem(dedo, faixaDoPainelDeZoom(t)), `altura ${altura}: o dedo cai no painel`).toBe(false);
    }
  });

  it("o teto do enquadramento é 1:1 — acima disso o cartão volta a crescer para cima do painel", () => {
    // Cerca do valor que o componente passa em `fitViewOptions`: devolver 2
    // (o padrão da lib) reabre o defeito do teste acima.
    expect(MAX_ZOOM_DO_ENQUADRAMENTO).toBe(1);
    expect(retanguloDoPrimeiroNo(tela(450)).width).toBeCloseTo(LAYOUT_NODE_WIDTH, 5);
    expect(retanguloDoPrimeiroNo(tela(450)).height).toBeCloseTo(LAYOUT_NODE_HEIGHT, 5);
  });
});

describe("#5464 a posição de nascimento do nó pela paleta", () => {
  it("no celular nasce centralizado, no topo, fora do canto do painel", () => {
    for (const altura of [300, 450, 640]) {
      const t = tela(altura);
      const primeiro = posicaoInicialDoNo(0, t);
      const cartao = {
        x: primeiro.x,
        y: primeiro.y,
        width: LAYOUT_NODE_WIDTH,
        height: LAYOUT_NODE_HEIGHT,
      };
      expect(primeiro.x, "o cartão começa à direita da coluna do painel").toBeGreaterThanOrEqual(
        PAINEL_DE_ZOOM.margem + PAINEL_DE_ZOOM.largura,
      );
      expect(primeiro.y, "nasce no topo, não no rodapé").toBeLessThanOrEqual(24);
      expect(seSobrepoem(cartao, faixaDoPainelDeZoom(t)), `altura ${altura}: nasce sob o painel`).toBe(false);
      expect(cartao.x + cartao.width).toBeLessThanOrEqual(LARGURA_DO_CELULAR);
    }
  });

  it("os nós seguintes descem em coluna, sem voltar para o canto do painel", () => {
    const t = tela(450);
    const primeiro = posicaoInicialDoNo(0, t);
    const segundo = posicaoInicialDoNo(1, t);
    expect(segundo.x).toBe(primeiro.x);
    expect(segundo.y - primeiro.y).toBe(LAYOUT_NODE_HEIGHT + 24);
    expect(segundo.y).toBeGreaterThan(primeiro.y);
  });

  it("no desktop a grade de sempre continua igual (4 por linha)", () => {
    expect(posicaoInicialDoNo(0, { largura: 1600, altura: 1000 })).toEqual({ x: 80, y: 80 });
    expect(posicaoInicialDoNo(4, { largura: 1600, altura: 1000 })).toEqual({ x: 80, y: 230 });
    expect(posicaoInicialDoNo(5, { largura: 1600, altura: 1000 })).toEqual({ x: 300, y: 230 });
  });

  it("sem medida de canvas (SSR, jsdom) cai na grade do desktop, nunca em x negativo", () => {
    expect(posicaoInicialDoNo(0, { largura: 0, altura: 0 })).toEqual({ x: 80, y: 80 });
  });
});
