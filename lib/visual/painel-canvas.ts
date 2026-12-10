/** Posicionamento compartilhado dos editores de nós sobre o canvas. */
export const painelCanvasLado = {
  esquerda: "lg:left-10 lg:right-auto",
  direita: "lg:right-4 lg:left-auto",
} as const;

export const painelCanvasSuperficie = "border border-border bg-surface shadow-sm";

/** A barra mede sua própria altura para reservar espaço também quando os controles quebram linha. */
export const barraCanvasPosicao = "relative mx-3 my-2 shrink-0 sm:mx-4 sm:my-4 [@media(max-height:480px)]:my-0!";
export const paletaCanvasPosicao = "absolute bottom-4 left-4 top-2 overflow-y-auto overscroll-contain";

/** No desktop, largura para os formulários e altura limitada ao conteúdo; no celular, gaveta inferior. */
export const painelCanvasFlutuante =
  "pointer-events-auto fixed inset-x-0 bottom-[var(--rodape-ocupado,0px)] z-40 flex max-h-[75vh] flex-col overflow-hidden rounded-t-lg shadow-lg lg:absolute lg:inset-x-auto lg:bottom-auto lg:top-4 lg:w-[clamp(18rem,28vw,24rem)] lg:max-h-[min(70dvh,540px,calc(100%_-_2rem))] lg:rounded-lg";

/** Mesmo invólucro de ícone dos nós do editor de follow-up. */
export const iconeNoChip = "flex h-6 w-6 shrink-0 items-center justify-center rounded-full";

/** Seleção discreta e adjacente à borda em ambos os editores visuais. */
export const selecaoNoCanvas = "ring-1 ring-accent ring-offset-0";
