"use client";

import { useSyncExternalStore } from "react";
import { proximoEstiloConexao, type EstiloConexao } from "@/lib/visual/estilo-conexao";

const chave = "canvas.estilo-conexao";
const evento = "canvas-estilo-alterado";
let temporario: EstiloConexao | undefined;

function ler(): EstiloConexao {
  if (temporario) return temporario;
  try {
    const valor = window.localStorage.getItem(chave);
    return valor === "suave" || valor === "fluida" ? valor : "angular";
  } catch {
    return "angular";
  }
}

function assinar(atualizar: () => void) {
  window.addEventListener("storage", atualizar);
  window.addEventListener(evento, atualizar);
  return () => {
    window.removeEventListener("storage", atualizar);
    window.removeEventListener(evento, atualizar);
  };
}

function alternar() {
  const proximo = proximoEstiloConexao(ler());
  try {
    window.localStorage.setItem(chave, proximo);
    temporario = undefined;
  } catch {
    temporario = proximo;
    // O navegador pode restringir armazenamento. A escolha ainda vale nesta sessão.
  }
  window.dispatchEvent(new Event(evento));
}

export function useEstiloConexao() {
  const estilo = useSyncExternalStore(assinar, ler, (): EstiloConexao => "angular");
  return [estilo, alternar] as const;
}
