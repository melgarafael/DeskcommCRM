import type { ReactNode } from "react";

/** Cancela apenas o padding do AppShell para o canvas ocupar toda a área principal. */
export function CanvasPageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="-m-4 flex h-[calc(100dvh-4rem-var(--faixas-de-cima,0px)-var(--rodape-ocupado,0px))] min-h-0 flex-col overflow-hidden sm:-m-6">
      {children}
    </div>
  );
}
