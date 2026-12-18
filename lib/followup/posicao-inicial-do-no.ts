import { getViewportForBounds, type FitViewOptions } from "@xyflow/react";

import { LAYOUT_NODE_HEIGHT, LAYOUT_NODE_WIDTH } from "./auto-layout";

/**
 * Onde o primeiro nó do editor de follow-up nasce e quanto o enquadramento
 * automático pode ampliá-lo (#5464).
 *
 * O defeito medido em tela de 375 px: num fluxo novo o XYFlow enquadra o
 * PRIMEIRO nó assim que ele é medido, e enquadrar um nó só é ampliá-lo até o
 * `maxZoom`. A 2x o cartão (224 px de largura) passa a ocupar ~312 px e a borda
 * esquerda cai em x≈31 — dentro da coluna do painel de zoom, que o XYFlow ancora
 * no canto inferior esquerdo. Em tela curta (a 375 px o `PublishBar` quebra em
 * várias linhas e a altura útil do canvas cai para ~300-450 px) a faixa do
 * painel sobe até a altura do cartão: o painel, que fica em `z-index: 5`,
 * recebe o toque e o nó não abre. Arrastar o canvas "resolvia" porque o nó anda
 * e o painel não — foi o que o roteiro do QA fez para conseguir tocar no nó.
 *
 * Duas regras moram aqui, e o canvas usa as duas:
 *  - `ENQUADRAMENTO`: o enquadramento não passa de 1:1 e deixa à esquerda a
 *    coluna do painel livre. O teto sozinho não basta: no celular o canvas mede
 *    a tela − 32 px, e um cartão de 224 px centralizado nele começa em x=32 (a
 *    320 px) ou x=59,5 (a 375 px) — dentro da coluna, que vai até x=61;
 *  - `posicaoInicialDoNo`: em tela estreita o nó nasce centralizado e no topo,
 *    longe do canto do painel mesmo sem enquadramento nenhum.
 */

/**
 * Medidas do `Controls` do XYFlow com o dedo (`app/globals.css`,
 * `@media (pointer: coarse)`): quatro botões de 44 px empilhados + 1 px de borda
 * em cima e embaixo = 46 × 180, ancorados a 15 px do canto inferior esquerdo
 * (a margem que a folha da lib dá a todo `.react-flow__panel`).
 */
export const PAINEL_DE_ZOOM = { margem: 15, largura: 46, altura: 180 } as const;

/** Teto do enquadramento automático. 1 = o nó aparece no tamanho real. */
export const MAX_ZOOM_DO_ENQUADRAMENTO = 1;

/** Onde começa o canvas livre: a borda direita da coluna do painel + 4 px. */
export const INICIO_LIVRE_DO_CANVAS = PAINEL_DE_ZOOM.margem + PAINEL_DE_ZOOM.largura + 4;

/** O `minZoom` padrão do XYFlow; o canvas não o troca. */
const MIN_ZOOM_DO_XYFLOW = 0.5;

/**
 * Um só enquadramento para abrir o fluxo, «Organizar» e o botão de encaixar do
 * painel de zoom. Os lados de cima, de baixo e da direita seguem a folga de
 * sempre (8% do canvas: no @xyflow 13 um número é lido em pixels, e o `0.2` da
 * v12 virava 0 px; "8%" é a folga que a v12 dava com 0,2); a esquerda é a
 * coluna do painel. No desktop isso é quase o mesmo número (8% de um canvas de
 * 768 px = 61 px por lado); a 320 px o cartão
 * não cabe inteiro à direita da coluna em 1:1, e o XYFlow reduz o zoom em vez de
 * pô-lo embaixo do painel.
 */
export const ENQUADRAMENTO = {
  padding: { top: "8%", right: "8%", bottom: "8%", left: `${INICIO_LIVRE_DO_CANVAS}px` as const },
  maxZoom: MAX_ZOOM_DO_ENQUADRAMENTO,
} satisfies FitViewOptions;

/**
 * Abaixo desta largura a tela é de celular: a paleta fixa de 224 px some (vira
 * drawer) e o nó nasce numa coluna só. É o mesmo corte `lg:` que o canvas já
 * usa para esconder a paleta.
 */
const LARGURA_DE_CELULAR = 640;

/** Folga entre o cartão e a borda do canvas. */
const FOLGA_DA_BORDA = 16;

/** Passo entre dois cartões empilhados (celular). */
const PASSO_VERTICAL = LAYOUT_NODE_HEIGHT + 24;

export type Tela = { largura: number; altura: number };
export type Retangulo = { x: number; y: number; width: number; height: number };
export type Ponto = { x: number; y: number };

/** A faixa que o painel de zoom ocupa, em coordenadas de tela do canvas. */
export function faixaDoPainelDeZoom(tela: Tela): Retangulo {
  return {
    x: PAINEL_DE_ZOOM.margem,
    y: tela.altura - PAINEL_DE_ZOOM.margem - PAINEL_DE_ZOOM.altura,
    width: PAINEL_DE_ZOOM.largura,
    height: PAINEL_DE_ZOOM.altura,
  };
}

/**
 * Onde o primeiro nó cai no canvas depois do enquadramento automático. A conta
 * é a do próprio XYFlow (`getViewportForBounds`, a que o `fitView` usa), não
 * uma cópia dela: uma cópia já divergiu da tela uma vez. `tela` é o CANVAS.
 */
export function retanguloDoPrimeiroNo(
  tela: Tela,
  opcoes: {
    maxZoom?: number;
    padding?: FitViewOptions["padding"];
    larguraDoNo?: number;
    alturaDoNo?: number;
  } = {},
): Retangulo {
  const larguraDoNo = opcoes.larguraDoNo ?? LAYOUT_NODE_WIDTH;
  const alturaDoNo = opcoes.alturaDoNo ?? LAYOUT_NODE_HEIGHT;
  const { x, y, zoom } = getViewportForBounds(
    { x: 0, y: 0, width: larguraDoNo, height: alturaDoNo },
    tela.largura,
    tela.altura,
    MIN_ZOOM_DO_XYFLOW,
    opcoes.maxZoom ?? ENQUADRAMENTO.maxZoom,
    opcoes.padding ?? ENQUADRAMENTO.padding,
  );
  return { x, y, width: larguraDoNo * zoom, height: alturaDoNo * zoom };
}

/** Dois retângulos se tocam? Borda encostada conta como toque. */
export function seSobrepoem(a: Retangulo, b: Retangulo): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** Onde o dedo cai quando toca o meio do cartão. */
export function centroDoRetangulo(r: Retangulo): Ponto {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** Um ponto, como retângulo de 1 px, para reusar `seSobrepoem`. */
export function pontoComoRetangulo(p: Ponto): Retangulo {
  return { x: p.x, y: p.y, width: 1, height: 1 };
}

/**
 * Posição do nó recém-criado pela paleta, em coordenadas de FLUXO (o canvas
 * nasce em 1:1, então elas coincidem com a tela enquanto ninguém der zoom).
 *
 * No celular é uma coluna só: o primeiro nasce centralizado e a 16 px do topo,
 * e os seguintes descem. Assim o canto inferior esquerdo — painel de zoom e
 * botão «Adicionar nó» — fica livre para o dedo. No desktop a grade de sempre
 * (4 por linha, passo de 220 px) continua igual: lá o canvas é largo e o painel
 * não disputa espaço com o nó.
 */
export function posicaoInicialDoNo(indice: number, tela: Tela): Ponto {
  if (tela.largura > 0 && tela.largura < LARGURA_DE_CELULAR) {
    const x = Math.max(INICIO_LIVRE_DO_CANVAS, Math.round((tela.largura - LAYOUT_NODE_WIDTH) / 2));
    return { x, y: FOLGA_DA_BORDA + indice * PASSO_VERTICAL };
  }
  return { x: 80 + (indice % 4) * 220, y: 80 + Math.floor(indice / 4) * 150 };
}
