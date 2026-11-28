import type { ReactNode } from "react";
import { CircleNotch, Warning } from "@/lib/ui/icons";

export function AssistenteEstado({
  tipo,
  children,
}: {
  tipo: "ocupado" | "erro";
  children: ReactNode;
}) {
  return (
    <div
      className={`flex items-start gap-2 text-sm ${tipo === "erro" ? "text-error-fg" : "text-text-muted"}`}
      role={tipo === "erro" ? "alert" : "status"}
    >
      {tipo === "erro" ? (
        <Warning size={16} className="mt-0.5 shrink-0" aria-hidden />
      ) : (
        <CircleNotch
          size={16}
          className="mt-0.5 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden
        />
      )}
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}
