import { describe, expect, it } from "vitest";

import { LAYOUT_NODE_HEIGHT, LAYOUT_NODE_WIDTH } from "./auto-layout";
import {
  ENQUADRAMENTO,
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
 *
 * A LARGURA é a do canvas, não a da tela: a página recua o canvas 16 px de cada
 * lado (medido pela tela, 01/12: a 320/360/375 o `[data-testid=flow-canvas]`
 * começa em x=16 e mede a tela − 32). Contar com a tela inteira deixava a conta
 * 32 px mais folgada que o celular — e o teste afirmava "não cruza" enquanto o
 * cartão cruzava o painel a 375 (1,5 px), 360 (9 px) e 320 (29 px).
 */
const RECUO_DO_CANVAS = 16;
const TELAS_DE_CELULAR = [320, 360, 375, 390, 414];
const ALTURAS_DO_CANVAS = [200, 260, 300, 360, 420, 450, 520, 640, 900];

function canvasDaTela(larguraDaTela: number): number {
  return larguraDaTela - 2 * RECUO_DO_CANVAS;
}

function tela(altura: number, larguraDaTela = 375): Tela {
  return { largura: canvasDaTela(larguraDaTela), altura };
}

describe("#5464 o primeiro nó nasce fora da faixa do painel de zoom", () => {
  it("o enquadramento a 2x punha o cartão sob o painel — é o defeito medido", () => {
    // `maxZoom: 2` é o padrão do XYFlow, e é o que o canvas usava: enquadrar um
    // nó só o amplia até 312 px de largura, com a borda esquerda em x≈31. Em
    // tela curta a faixa do painel sobe e o cartão entra nela.
    const comDefeito = [300, 360, 420].map((altura) => {
      const t = tela(altura);
      return seSobrepoem(retanguloDoPrimeiroNo(t, { maxZoom: 2, padding: "8%" }), faixaDoPainelDeZoom(t));
    });
    expect(comDefeito, "o layout antigo (2x) tem de cruzar o painel — senão este teste não mede nada").toContain(true);
  });

  it("só o teto de 1:1, com a folga simétrica, ainda cruzava o painel — medido pela tela em 01/12", () => {
    // A prova de tela da rodada 3 (vps-aulas, banco fresco): com `padding: 0.2` (v12; "8%" no @xyflow 13)
    // nos quatro lados o cartão ficava centrado no canvas e começava em x=32
    // (tela 320), 52 (360) e 59,5 (375), antes do fim da coluna do painel (61).
    for (const larguraDaTela of [320, 360, 375]) {
      const t = tela(300, larguraDaTela);
      const cartao = retanguloDoPrimeiroNo(t, { maxZoom: 1, padding: "8%" });
      expect(seSobrepoem(cartao, faixaDoPainelDeZoom(t)), `tela ${larguraDaTela}`).toBe(true);
    }
  });

  it("com o ENQUADRAMENTO o cartão não toca a faixa do painel em nenhuma tela de celular", () => {
    for (const larguraDaTela of TELAS_DE_CELULAR) {
      for (const altura of ALTURAS_DO_CANVAS) {
        const t = tela(altura, larguraDaTela);
        const largura = t.largura;
        const cartao = retanguloDoPrimeiroNo(t);
        const painel = faixaDoPainelDeZoom(t);
        expect(
          seSobrepoem(cartao, painel),
          `tela ${larguraDaTela} (canvas ${largura})×${altura}: cartão ${JSON.stringify(cartao)} cruza o painel ${JSON.stringify(painel)}`,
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
    for (const larguraDaTela of TELAS_DE_CELULAR) for (const altura of ALTURAS_DO_CANVAS) {
      const t = tela(altura, larguraDaTela);
      const cartao = retanguloDoPrimeiroNo(t);
      const dedo = pontoComoRetangulo(centroDoRetangulo(cartao));
      expect(seSobrepoem(dedo, cartao), `${larguraDaTela}×${altura}: o dedo cai fora do cartão`).toBe(true);
      expect(seSobrepoem(dedo, faixaDoPainelDeZoom(t)), `${larguraDaTela}×${altura}: o dedo cai no painel`).toBe(false);
    }
  });

  it("no desktop o enquadramento de um nó segue o de antes (centrado, 1:1)", () => {
    // Canvas medido a 1280 px na prova de tela: 768 × 547. Lá a coluna do
    // painel está longe, e a folga da esquerda não move o cartão.
    const desktop = { largura: 768, altura: 547 };
    expect(retanguloDoPrimeiroNo(desktop)).toEqual(retanguloDoPrimeiroNo(desktop, { padding: "8%" }));
  });

  it("o teto do enquadramento é 1:1 — acima disso o cartão volta a crescer para cima do painel", () => {
    // Cerca do valor que o componente passa em `fitViewOptions`: devolver 2
    // (o padrão da lib) reabre o defeito do teste acima.
    expect(MAX_ZOOM_DO_ENQUADRAMENTO).toBe(1);
    expect(ENQUADRAMENTO.maxZoom).toBe(MAX_ZOOM_DO_ENQUADRAMENTO);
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
      expect(cartao.x + cartao.width).toBeLessThanOrEqual(t.largura);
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
