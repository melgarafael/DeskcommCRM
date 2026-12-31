"use client";

import { useT } from "@/hooks/i18n/useT";
import { useDecisoesPendentes } from "@/hooks/trabalhadores/useDecisoesPendentes";
import { cn } from "@/lib/utils";

/** Quantas tarefas da equipe de IA esperam uma decisão da pessoa. */
export function ContadorDeTrabalhadores({ compacto }: { compacto: boolean }) {
  const t = useT();
  const { data } = useDecisoesPendentes();
  const pendentes = data?.data.total ?? 0;
  if (pendentes === 0) return null;
  const texto = String(pendentes);
  const rotulo =
    pendentes === 1 ? t("1 tarefa esperando você") : t("{n} tarefas esperando você").replace("{n}", texto);
  return (
    <span
      data-testid="contador-de-trabalhadores"
      aria-label={rotulo}
      title={rotulo}
      className={cn(
        "rounded-full bg-red-600 text-[10px] font-semibold leading-none text-white tabular-nums",
        compacto ? "absolute top-1 right-1 h-2 w-2" : "ml-auto px-1.5 py-0.5",
      )}
    >
      {compacto ? null : texto}
    </span>
  );
}
