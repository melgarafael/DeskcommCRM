"use client";
import { useSyncExternalStore } from "react";

/** De quanto em quanto tempo o relógio compartilhado avança. */
export const TIQUE_DO_RELOGIO_MS = 30_000;

let agora = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;
const ouvintes = new Set<() => void>();

function assinar(avisar: () => void): () => void {
  ouvintes.add(avisar);
  if (ouvintes.size === 1) {
    agora = Date.now();
    timer = setInterval(() => {
      agora = Date.now();
      ouvintes.forEach((ouvinte) => ouvinte());
    }, TIQUE_DO_RELOGIO_MS);
  }
  return () => {
    ouvintes.delete(avisar);
    if (ouvintes.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

function lerAgora(): number {
  // Sem ninguém assinando o valor guardado envelhece: renova-o se passou um tique.
  if (ouvintes.size === 0 && Date.now() - agora >= TIQUE_DO_RELOGIO_MS) agora = Date.now();
  return agora;
}

const semAssinatura = () => () => {};

/**
 * O "agora" (ms) de um relógio compartilhado que avança a cada 30 s enquanto
 * `ativo`. Fora disso devolve o último valor sem manter timer. Sem `setState` no
 * corpo de efeito: o React lê o instante por `useSyncExternalStore`.
 */
export function useRelogio(ativo: boolean): number {
  return useSyncExternalStore(ativo ? assinar : semAssinatura, lerAgora, () => 0);
}
