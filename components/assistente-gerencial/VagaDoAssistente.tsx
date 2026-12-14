"use client";

import { useSyncExternalStore } from "react";

/**
 * A VAGA DO ASSISTENTE NA CONVERSA DO CELULAR (#6111).
 *
 * Abaixo de `md`, a conversa aberta é uma camada `fixed` em `z-[45]`
 * (`CAMADA_DA_CONVERSA`, em `components/inbox/InboxLayout.tsx`) e cobre o
 * botão flutuante (`z-40`) como cobre a barra de abas. É justamente ali que a
 * pergunta "por que esta mensagem não chegou?" faz sentido. Subir o botão por
 * cima da camada o poria sobre o composer e a última bolha; em vez disso a
 * barra do celular oferece esta vaga, e o `AssistenteFlutuante` — que só é
 * montado para quem pode usá-lo — se desenha nela por portal. Sem Assistente,
 * a vaga fica vazia e não ocupa nada (`display: contents`).
 */
let vaga: HTMLElement | null = null;
const ouvintes = new Set<() => void>();

function ocupar(no: HTMLElement | null) {
  vaga = no;
  for (const ouvir of ouvintes) ouvir();
}

function assinar(ouvir: () => void) {
  ouvintes.add(ouvir);
  return () => {
    ouvintes.delete(ouvir);
  };
}

export function VagaDoAssistente() {
  return <span ref={ocupar} data-vaga-do-assistente="" className="contents" />;
}

export function useVagaDoAssistente(): HTMLElement | null {
  return useSyncExternalStore(
    assinar,
    () => vaga,
    () => null,
  );
}
