"use client";
import { useT } from "@/hooks/i18n/useT";

/**
 * Progresso de uma importação enviada em lotes (`lib/csv/lotes.ts`).
 *
 * Mede LOTES concluídos, não linhas: o servidor só responde por lote inteiro, e
 * uma barra de linhas que avança sozinha prometeria um progresso que ninguém mediu.
 */
export function ProgressoDosLotes({
  lotesFeitos,
  totalDeLotes,
  totalDeLinhas,
  enviando,
}: {
  lotesFeitos: number;
  totalDeLotes: number;
  totalDeLinhas: number;
  enviando: boolean;
}) {
  const t = useT();
  const pct = totalDeLotes === 0 ? 0 : Math.round((lotesFeitos / totalDeLotes) * 100);
  return (
    <div className="space-y-1.5" data-testid="progresso-dos-lotes">
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={totalDeLotes}
        aria-valuenow={lotesFeitos}
        aria-label={t("Progresso da importação")}
        className="h-2 w-full overflow-hidden rounded-full bg-surface"
      >
        <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">
        {enviando ? t("Enviando lote") : t("Lotes enviados:")}{" "}
        {Math.min(lotesFeitos + (enviando ? 1 : 0), totalDeLotes)} {t("de")} {totalDeLotes} ·{" "}
        {totalDeLinhas} {t("linhas na planilha")}
      </p>
    </div>
  );
}
