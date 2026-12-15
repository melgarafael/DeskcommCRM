"use client";

/**
 * Atualiza a página do painel na TV a cada `intervaloMs`, sem recarregar a
 * página inteira: `router.refresh()` pede ao servidor só o conteúdo novo dos
 * componentes de servidor, e o "Atualizado às" vem junto. Aba escondida não
 * pede nada; ao voltar a ficar visível, atualiza na hora se o prazo passou.
 */
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function AtualizarSozinho({ intervaloMs }: { intervaloMs: number }) {
  const router = useRouter();
  useEffect(() => {
    let ultima = Date.now();
    const atualizar = () => {
      if (document.visibilityState !== "visible") return;
      ultima = Date.now();
      router.refresh();
    };
    const relogio = window.setInterval(atualizar, intervaloMs);
    const aoVoltar = () => {
      if (Date.now() - ultima >= intervaloMs) atualizar();
    };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      window.clearInterval(relogio);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, [router, intervaloMs]);
  return null;
}
