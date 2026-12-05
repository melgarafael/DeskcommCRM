"use client";

import { useEffect, useState } from "react";

/**
 * Um `useState` de texto que sobrevive à troca de aba: o rascunho fica neste navegador até ser
 * enviado ou apagado. Só para telas que renderizam depois de carregar dados no cliente.
 */
export function useTextoLembrado(chave: string) {
  const [valor, setValor] = useState(() => {
    try {
      return localStorage.getItem(chave) ?? "";
    } catch {
      return "";
    }
  });

  useEffect(() => {
    try {
      if (valor) localStorage.setItem(chave, valor);
      else localStorage.removeItem(chave);
    } catch {
      // Sem armazenamento (janela anônima, cota cheia), o campo segue funcionando sem lembrar.
    }
  }, [chave, valor]);

  return [valor, setValor] as const;
}
