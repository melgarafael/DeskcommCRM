"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export function useSobreposicaoDoFollowup() {
  const canvasRef = useRef<HTMLDivElement>(null);
  const verificacaoPendente = useRef<number | null>(null);
  const canvasLivreRef = useRef(false);
  const [canvasLivre, setCanvasLivre] = useState(false);
  const [sinalCanvas, setSinalCanvas] = useState(0);

  const verificarSobreposicaoDoAssistente = useCallback(() => {
    if (canvasLivreRef.current || verificacaoPendente.current !== null) return;
    verificacaoPendente.current = requestAnimationFrame(() => {
      verificacaoPendente.current = null;
      const area = canvasRef.current;
      const barra = area?.querySelector<HTMLElement>('[data-followup-history="collapsed"]');
      if (!area || !barra || canvasLivreRef.current) return;
      const limite = barra.getBoundingClientRect();
      const sobreposto = Array.from(area.querySelectorAll<HTMLElement>(".react-flow__node")).some(
        (no) => {
          const posicao = no.getBoundingClientRect();
          return (
            Math.min(posicao.right, limite.right) - Math.max(posicao.left, limite.left) > 8 &&
            Math.min(posicao.bottom, limite.bottom) - Math.max(posicao.top, limite.top) > 8
          );
        },
      );
      if (sobreposto) {
        canvasLivreRef.current = true;
        setCanvasLivre(true);
        setSinalCanvas((atual) => atual + 1);
      }
    });
  }, []);

  useEffect(
    () => () => {
      if (verificacaoPendente.current !== null) cancelAnimationFrame(verificacaoPendente.current);
    },
    [],
  );

  const retomarConversa = useCallback(() => {
    canvasLivreRef.current = false;
    setCanvasLivre(false);
  }, []);

  return {
    canvasRef,
    canvasLivre,
    sinalCanvas,
    verificarSobreposicaoDoAssistente,
    retomarConversa,
  };
}
