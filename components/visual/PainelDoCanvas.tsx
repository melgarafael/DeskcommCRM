"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { X } from "@/lib/ui/icons";
import {
  painelCanvasFlutuante,
  painelCanvasLado,
  painelCanvasSuperficie,
} from "@/lib/visual/painel-canvas";

export function PainelDoCanvas({
  lado,
  aberto = true,
  aoFechar,
  children,
  rodape,
  classeConteudo = "min-h-0 flex-1 overflow-y-auto p-4 pt-0",
  "data-testid": testId,
}: {
  lado: keyof typeof painelCanvasLado;
  aberto?: boolean;
  aoFechar: () => void;
  children: ReactNode;
  /**
   * Ação que age sobre o item ABERTO e por isso mora no painel, fora da área
   * rolável. Abaixo de `lg` o painel vira folha de baixo de 75vh e cobre a
   * barra de ações do editor: o que só existe lá fica inalcançável pelo toque.
   */
  rodape?: ReactNode;
  classeConteudo?: string;
  "data-testid": string;
}) {
  const t = useT();
  return (
    <aside
      data-testid={testId}
      className={
        aberto
          ? `${painelCanvasFlutuante} ${painelCanvasSuperficie} ${painelCanvasLado[lado]}`
          : "hidden"
      }
    >
      {aberto && (
        <div className="flex shrink-0 justify-end p-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={aoFechar}
            aria-label={t("Fechar")}
          >
            <X size={16} aria-hidden />
          </Button>
        </div>
      )}
      <div className={classeConteudo}>{children}</div>
      {rodape && aberto && (
        <div className="shrink-0 border-t border-border p-3" data-testid={testId ? `${testId}-rodape` : undefined}>
          {rodape}
        </div>
      )}
    </aside>
  );
}
