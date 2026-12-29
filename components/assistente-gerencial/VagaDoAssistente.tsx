"use client";

import { useSyncExternalStore } from "react";

// As duas barras podem estar montadas juntas. A da conversa fica oculta a partir
// de md (#6111). No computador a busca continua visível mesmo sem conversa, e
// a troca de conversa não pode apagar a vaga dela (#7205).
type Local = "busca" | "conversa";
type Vaga = { local: Local; elemento: HTMLElement };
const vagas: Record<Local, Vaga | null> = { busca: null, conversa: null };
const ouvintes = new Set<() => void>();
const COMPUTADOR = "(min-width: 48rem)";

function registrar(local: Local) {
  return (elemento: HTMLElement | null) => {
    vagas[local] = elemento ? { local, elemento } : null;
    for (const ouvir of ouvintes) ouvir();
  };
}

const naBusca = registrar("busca");
const naConversa = registrar("conversa");

function assinar(ouvir: () => void) {
  ouvintes.add(ouvir);
  const largura = window.matchMedia?.(COMPUTADOR);
  largura?.addEventListener("change", ouvir);
  return () => {
    largura?.removeEventListener("change", ouvir);
    ouvintes.delete(ouvir);
  };
}

// Sem permissão para o Assistente, o portal não é montado e a vaga não ocupa espaço.
export function VagaDoAssistente({ local = "conversa" }: { local?: Local }) {
  return (
    <span
      ref={local === "busca" ? naBusca : naConversa}
      data-vaga-do-assistente={local}
      className="contents"
    />
  );
}

function vagaVisivel() {
  return window.matchMedia?.(COMPUTADOR).matches ? vagas.busca : vagas.conversa;
}

export function useVagaDoAssistente() {
  return useSyncExternalStore(assinar, vagaVisivel, () => null);
}
