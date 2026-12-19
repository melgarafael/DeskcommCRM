"use client";

import { Eye, EyeSlash } from "@/lib/ui/icons";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/hooks/i18n/useT";
import { VISTAS, type Vista } from "@/lib/inbox/vista";
import { cn } from "@/lib/utils";

import { useVista } from "./vista-context";

/**
 * O interruptor Vista simple / Vista completa. Usa o `Tabs` do app (setas, Home
 * e End vêm do Radix) e a fila de `TabsList`, que já rola por dentro, centra
 * quando cabe e dá 44 px de alto no celular — a página nunca ganha rolagem lateral.
 */
export function InterruptorDeVista({ className, compacto = false }: { className?: string; compacto?: boolean }) {
  const t = useT();
  const { vista, setVista } = useVista();
  if (compacto) {
    // Ícone pequeno: um clique alterna. O rótulo diz a vista a que se vai passar.
    const destino: Vista = vista === "simples" ? "completa" : "simples";
    const rotulo = destino === "completa" ? t("Vista completa") : t("Vista simples");
    return (
      <button
        type="button"
        onClick={() => setVista(destino)}
        aria-label={rotulo}
        title={rotulo}
        data-testid="interruptor-de-vista"
        data-vista={vista}
        className={cn(
          "inline-flex size-11 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-elevated hover:text-text lg:size-9",
          "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          className,
        )}
      >
        {vista === "simples" ? <EyeSlash size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
      </button>
    );
  }
  return (
    <Tabs value={vista} onValueChange={(v) => setVista(v as Vista)} className={cn("min-w-0", className)}>
      <TabsList aria-label={t("Vista")} className="max-w-full">
        {VISTAS.map((v) => (
          <TabsTrigger key={v} value={v} className="flex-1 sm:flex-none">
            {v === "simples" ? t("Vista simples") : t("Vista completa")}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
