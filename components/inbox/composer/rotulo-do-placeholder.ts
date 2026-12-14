"use client";

import { useSyncExternalStore } from "react";

/**
 * O RÓTULO DO COMPOSITOR SÓ ENCOLHE ONDE ELE NÃO CABE (#6181).
 *
 * Medido com a fonte do `body` (Atkinson, 16px) e o CSS do produto: o texto
 * «Escreva uma mensagem…» ocupa 182px. A 375px a área útil do campo tem 177px
 * (`padding` de 12px de cada lado já descontado) e o texto quebra em duas
 * linhas dentro de um campo de uma linha só; a 320px é pior. A 390px o campo
 * tem ~192px e o texto completo cabe. Daí a faixa: dela para cima, completo.
 *
 * ─── Por que `useSyncExternalStore`, e não `useState` + `useEffect` ─────────
 *
 * O `getServerSnapshot` devolve `true`: no servidor e na PRIMEIRA renderização
 * do cliente (a da hidratação) o rótulo é o completo, igual dos dois lados —
 * nenhuma divergência de HTML. A leitura do `matchMedia` só acontece no
 * snapshot do cliente, e a troca para o rótulo curto chega na re-renderização
 * que o React já dispara sozinho ao comparar os dois snapshots. É o mesmo
 * padrão do `useDepoisDeMontar` e do `useDesktopDoCanvas`; `useState` com
 * inicializador lendo `window` seria hydration mismatch (cerca da #690).
 *
 * ─── Isto NÃO é o caso do layout do inbox ──────────────────────────────────
 *
 * O `InboxLayout` evita media query em JS porque lá a escolha é da COLUNA: uma
 * leitura atrasada pintaria a tela no layout errado e piscaria. Aqui o que
 * troca é um atributo de texto, na mesma caixa e no mesmo lugar — a primeira
 * pintura já está correta, só com a frase completa.
 */
export const ROTULO_COMPLETO_CABE = "(min-width: 390px)";

function observar(atualizar: () => void) {
  const media = window.matchMedia?.(ROTULO_COMPLETO_CABE);
  // `?.` na MÃO e não só no `matchMedia`: jsdom não implementa `matchMedia` e
  // os dublês dos testes devolvem só `{ matches, media }` (Composer.test.tsx).
  // Um `MediaQueryList` sem `addEventListener` é instalador antigo, não motivo
  // para derrubar o compositor inteiro.
  media?.addEventListener?.("change", atualizar);
  return () => media?.removeEventListener?.("change", atualizar);
}

/** `true` a partir de 390px — onde o texto completo do placeholder cabe. */
export function useRotuloCompletoCabe(): boolean {
  return useSyncExternalStore(
    observar,
    () => window.matchMedia?.(ROTULO_COMPLETO_CABE).matches ?? true,
    () => true,
  );
}
