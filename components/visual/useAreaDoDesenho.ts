"use client";

import { useLayoutEffect, useRef } from "react";
import { useReactFlow, type FitViewOptions } from "@xyflow/react";

/** Ao abrir o formulário lateral, revela o cartão sem mudar sua posição no grafo. */
export function useAreaDoDesenho(selecao: string | null, enquadramento: FitViewOptions) {
  const editor = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const { fitView, getNodes, getViewport, setViewport } = useReactFlow();

  // O rodapé pode reservar espaço só depois do primeiro enquadramento. Observe
  // o editor inteiro para também acompanhar a rotação, sem zerar o zoom a cada
  // abertura de um painel ou mudança na barra de ações.
  useLayoutEffect(() => {
    if (!editor.current) return;
    let quadro = 0;
    const observador = new ResizeObserver(() => {
      cancelAnimationFrame(quadro);
      quadro = requestAnimationFrame(() => {
        if (getNodes().length) void fitView(enquadramento);
      });
    });
    observador.observe(editor.current);
    return () => {
      observador.disconnect();
      cancelAnimationFrame(quadro);
    };
  }, [enquadramento, fitView, getNodes]);

  useLayoutEffect(() => {
    if (!selecao || !area.current || !window.matchMedia("(min-width: 1024px)").matches) return;
    const no = area.current.querySelector(`.react-flow__node[data-id="${CSS.escape(selecao)}"]`);
    if (!no) return;
    const limite = area.current.getBoundingClientRect();
    const caixa = no.getBoundingClientRect();
    const margem = 8;
    const esquerda = Math.max(limite.left + margem, Math.min(caixa.left, limite.right - margem - caixa.width));
    if (Math.abs(esquerda - caixa.left) < 1) return;
    const vista = getViewport();
    void setViewport({ ...vista, x: vista.x + esquerda - caixa.left });
  }, [selecao, getViewport, setViewport]);

  return { editor, area };
}
