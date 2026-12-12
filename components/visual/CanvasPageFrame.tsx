import type { ReactNode } from "react";

/** Cancela apenas o padding do AppShell para o canvas ocupar toda a área principal. */
export function CanvasPageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="fundo-do-editor-canvas -m-4 flex flex-col overflow-hidden sm:-m-6">
      {children}
    </div>
  );
}
