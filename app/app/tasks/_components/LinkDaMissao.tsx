"use client";

import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import type { Tarefa } from "@/lib/tarefas/tipos";
import { Robot } from "@/lib/ui/icons";

/** O caminho de volta à missão que criou a tarefa. O servidor só manda o vínculo a quem pode abri-la. */
export function LinkDaMissao({ tarefa }: { tarefa: Pick<Tarefa, "missao_id"> }) {
  const t = useT();
  if (!tarefa.missao_id) return null;
  return (
    <Link
      href={`/app/trabalhadores/tarefas/${tarefa.missao_id}`}
      className="flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
    >
      <Robot size={12} aria-hidden className="shrink-0" />
      {t("Ver a missão de origem")}
    </Link>
  );
}
