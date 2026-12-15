"use client";

import { useSyncExternalStore, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/hooks/i18n/useT";
import { DotsThree } from "@/lib/ui/icons";

const desktop = "(min-width: 64rem)";

function observarDesktop(atualizar: () => void) {
  const media = window.matchMedia?.(desktop);
  media?.addEventListener("change", atualizar);
  return () => media?.removeEventListener("change", atualizar);
}

export function useDesktopDoCanvas() {
  return useSyncExternalStore(
    observarDesktop,
    () => window.matchMedia?.(desktop).matches ?? true,
    () => false,
  );
}

// Um único conjunto de controles, inclusive para os diálogos e seletores de configuração.
export function MaisAcoesDoCanvas({ desktop, children }: { desktop: boolean; children: ReactNode }) {
  const t = useT();
  if (desktop) return children;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="icon" aria-label={t("Mais ações")}>
          <DotsThree aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        aria-label={t("Mais ações")}
        className="flex max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-1rem)] flex-wrap items-center gap-3 overflow-y-auto [&>*]:max-w-full"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
