"use client";

import { useLayoutEffect, useRef } from "react";
import { useReactFlow } from "@xyflow/react";

/** Ao abrir o formulário lateral, revela o cartão sem mudar sua posição no grafo. */
export function useAreaDoDesenho(selecao: string | null) {
  const area = useRef<HTMLDivElement>(null);
  const { getViewport, setViewport } = useReactFlow();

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

  return area;
}
