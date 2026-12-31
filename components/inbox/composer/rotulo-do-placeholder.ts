"use client";

import { useEffect, useState } from "react";

/**
 * O RÓTULO DO COMPOSITOR SAI DA ÁREA ÚTIL REAL DO CAMPO (#6181).
 *
 * ─── O que a tela mostrou ───────────────────────────────────────────────────
 *
 * Numa instalação nova a linha do compositor leva Anexar (44) + Emoji (44) +
 * «Sugerir resposta» (36) + campo + Gravar áudio (44). A área útil do campo
 * (`clientWidth` menos o `padding` de 12px de cada lado) fica em 70px a 320,
 * 125px a 375 e 140px a 390. Na Atkinson 16px o texto completo «Escreva uma
 * mensagem…» mede ~180px; o curto «Mensagem…», 89px. O corte por largura de
 * JANELA (390px) não enxergava isso: a 390 o campo tem 140px úteis e o texto
 * completo quebrava em duas linhas (scrollHeight 64 contra clientHeight 42);
 * a 320 o curto (89px) também não cabia nos 70px úteis.
 *
 * A escolha certa é a área útil do PRÓPRIO CAMPO, medida e observada com
 * `ResizeObserver` — a janela pode estar larga enquanto a coluna do inbox (ou
 * os botões da linha) come o espaço.
 *
 * ─── As três faixas ─────────────────────────────────────────────────────────
 *
 * `>= 182px` (com folga sobre os 180px medidos): texto completo.
 * `>= 92px` (com folga sobre os 89px medidos): texto curto.
 * abaixo disso: o curto cortado com reticências, como o `truncar()` do
 * repositório — o corte é declarado e cabe numa linha só.
 *
 * ─── Hidratação ─────────────────────────────────────────────────────────────
 *
 * O `useState` começa em `null` (determinístico), então servidor e primeira
 * renderização do cliente mostram o texto completo — nenhuma divergência de
 * HTML. A leitura do DOM só acontece no `useEffect`, depois de montar, no
 * mesmo padrão da cerca da #690.
 */

/** Largura medida de «Escreva uma mensagem…» na Atkinson 16px (com folga). */
const LARGURA_MINIMA_DO_COMPLETO = 182;
/** Largura medida de «Mensagem…» na Atkinson 16px (com 3px de folga). */
const LARGURA_MINIMA_DO_CURTO = 92;
/**
 * Os mesmos dois cortes para a nota interna: «Nota interna · só o time vê» e
 * «Só o time vê…», medidos na mesma fonte.
 */
export const MINIMOS_DA_NOTA: MinimosDoRotulo = { completo: 210, curto: 108 };
/**
 * Estimativa conservadora por caractere na Atkinson 16px (a medição real de
 * «Mensagem…» dá 9,9px/char): usada só no corte, para o texto caber de fato.
 */
const LARGURA_POR_CARACTERE = 11;

/** A área útil (px) a partir da qual cada versão do rótulo cabe numa linha. */
export interface MinimosDoRotulo {
  completo: number;
  curto: number;
}

const MINIMOS_DA_MENSAGEM: MinimosDoRotulo = {
  completo: LARGURA_MINIMA_DO_COMPLETO,
  curto: LARGURA_MINIMA_DO_CURTO,
};

function pxDoCss(valor: string): number {
  const numero = Number.parseFloat(valor);
  return Number.isFinite(numero) ? numero : 0;
}

/**
 * Corta o rótulo curto para caber na área útil, declarando o corte com
 * reticências. A reticência que já vem no rótulo é substituída, não somada.
 */
export function cortarComReticencias(texto: string, larguraUtil: number): string {
  const base = texto.endsWith("…") ? texto.slice(0, -1) : texto;
  const cabem = Math.floor(larguraUtil / LARGURA_POR_CARACTERE);
  if (cabem <= 1) return "…";
  return `${base.slice(0, cabem - 1)}…`;
}

/**
 * A regra pura: qual texto o campo mostra para a área útil medida.
 * `null` (servidor, primeira renderização ou campo sem largura) → completo.
 */
export function rotuloDoPlaceholder(
  completo: string,
  curto: string,
  larguraUtil: number | null,
  minimos: MinimosDoRotulo = MINIMOS_DA_MENSAGEM,
): string {
  if (larguraUtil === null || larguraUtil <= 0) return completo;
  if (larguraUtil >= minimos.completo) return completo;
  if (larguraUtil >= minimos.curto) return curto;
  return cortarComReticencias(curto, larguraUtil);
}

/**
 * A área útil (px) do campo, medida no DOM e acompanhada pelo
 * `ResizeObserver`. Devolve `null` enquanto não há medida — o chamador cai no
 * rótulo completo, que é o snapshot seguro para o servidor e a hidratação.
 */
export function useLarguraUtilDoCampo(elemento: HTMLElement | null): number | null {
  const [larguraUtil, setLarguraUtil] = useState<number | null>(null);

  useEffect(() => {
    if (!elemento) {
      setLarguraUtil(null);
      return;
    }

    const medir = () => {
      const estilo = window.getComputedStyle(elemento);
      const util =
        elemento.clientWidth - pxDoCss(estilo.paddingLeft) - pxDoCss(estilo.paddingRight);
      setLarguraUtil(util > 0 ? util : null);
    };

    medir();

    if (typeof ResizeObserver === "undefined") return;
    const observador = new ResizeObserver(medir);
    observador.observe(elemento);
    return () => observador.disconnect();
  }, [elemento]);

  return larguraUtil;
}
