/** Posicionamento compartilhado dos editores de nós sobre o canvas. */
export const painelCanvasLado = {
  esquerda: "lg:left-10 lg:right-auto",
  direita: "lg:right-10 lg:left-auto",
} as const;

export const painelCanvasSuperficie = "border border-border bg-surface shadow-sm";

/** Mesmo recuo da barra do Studio nas três páginas de canvas. */
export const barraCanvasPosicao = "absolute inset-x-4 top-4 sm:inset-x-10 sm:top-10";
export const paletaCanvasPosicao = "absolute left-4 top-24 lg:left-10";

/** No desktop, largura da paleta e altura limitada ao conteúdo; no celular, gaveta inferior. */
export const painelCanvasFlutuante =
  "pointer-events-auto fixed inset-x-0 bottom-[var(--rodape-ocupado,0px)] z-40 flex max-h-[75vh] flex-col overflow-hidden rounded-t-lg shadow-lg lg:absolute lg:inset-x-auto lg:bottom-auto lg:top-28 lg:w-56 lg:max-h-[min(70dvh,540px)] lg:rounded-lg";

/** Mesmo invólucro de ícone dos nós do editor de follow-up. */
export const iconeNoChip = "flex h-6 w-6 shrink-0 items-center justify-center rounded-full";

/** Seleção discreta e adjacente à borda em ambos os editores visuais. */
export const selecaoNoCanvas = "ring-1 ring-accent ring-offset-0";
