"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

type Posicao = { x: number; y: number };
const MARGEM = 8;
const limitar = (valor: number, maximo: number) =>
  Math.max(MARGEM, Math.min(valor, Math.max(MARGEM, maximo)));

/** Apenas apresentação: o assistente e seu histórico permanecem montados no editor. */
export function useJanelaAssistenteCanvas() {
  const [aberta, setAberta] = useState(false);
  const [posicao, setPosicao] = useState<Posicao | null>(null);
  const painelRef = useRef<HTMLElement>(null);
  const arrasteRef = useRef<{ id: number; dx: number; dy: number } | null>(null);

  useEffect(() => {
    if (!aberta) return;
    function mover(event: PointerEvent) {
      const arraste = arrasteRef.current;
      const painel = painelRef.current;
      if (!arraste || arraste.id !== event.pointerId || !painel) return;
      const rect = painel.getBoundingClientRect();
      const x = limitar(event.clientX - arraste.dx, window.innerWidth - rect.width - MARGEM);
      const y = limitar(event.clientY - arraste.dy, window.innerHeight - rect.height - MARGEM);
      setPosicao({ x, y });
    }
    function soltar(event: PointerEvent) {
      if (arrasteRef.current?.id === event.pointerId) arrasteRef.current = null;
    }
    function aoRedimensionar() {
      const painel = painelRef.current;
      if (!painel) return;
      const rect = painel.getBoundingClientRect();
      setPosicao(
        (anterior) =>
          anterior && {
            x: limitar(anterior.x, window.innerWidth - rect.width - MARGEM),
            y: limitar(anterior.y, window.innerHeight - rect.height - MARGEM),
          },
      );
    }
    window.addEventListener("resize", aoRedimensionar);
    window.addEventListener("pointermove", mover);
    window.addEventListener("pointerup", soltar);
    window.addEventListener("pointercancel", soltar);
    return () => {
      window.removeEventListener("resize", aoRedimensionar);
      window.removeEventListener("pointermove", mover);
      window.removeEventListener("pointerup", soltar);
      window.removeEventListener("pointercancel", soltar);
    };
  }, [aberta]);

  function iniciarArraste(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !painelRef.current) return;
    if (event.target instanceof Element && event.target.closest("button, a, [data-no-drag]"))
      return;
    const rect = painelRef.current.getBoundingClientRect();
    arrasteRef.current = {
      id: event.pointerId,
      dx: event.clientX - rect.left,
      dy: event.clientY - rect.top,
    };
    event.preventDefault();
  }

  return {
    aberta,
    posicao,
    painelRef,
    iniciarArraste,
    alternar: () => setAberta((atual) => !atual),
  };
}
