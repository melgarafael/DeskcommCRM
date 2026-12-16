"use client";

import { Check, Fire } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

interface SdrProgressBarProps {
  done: number;
  total: number;
}

export function SdrProgressBar({ done, total }: SdrProgressBarProps) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const allDone = total > 0 && done >= total;

  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="mb-2 flex items-center justify-between text-sm">
        <span className="flex items-center gap-1.5 font-medium text-muted-foreground">
          {allDone ? (
            <>
              <Check className="h-4 w-4 text-emerald-600" weight="bold" />
              Tudo concluido!
            </>
          ) : (
            <>
              <Fire className="h-4 w-4 text-orange-500" />
              {done} de {total} atividades
            </>
          )}
        </span>
        <span className={cn("text-xs font-semibold", allDone ? "text-emerald-600" : "text-muted-foreground")}>
          {pct}%
        </span>
      </div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full transition-all duration-500",
            allDone ? "bg-emerald-500" : "bg-primary",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
