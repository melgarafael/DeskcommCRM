import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * O topo de uma tela: título, uma linha do que ela resolve, o estado atual e as
 * ações. Uma por tela, sempre o primeiro bloco.
 *
 * `estado` é um `Badge`: responde "está funcionando?" antes de a pessoa ler
 * qualquer campo. Em tela de lista, `descricao` é a contagem ("12 usuários").
 */
export function CabecalhoDaTela({
  titulo,
  descricao,
  estado,
  acoes,
  className,
}: {
  titulo: ReactNode;
  descricao?: ReactNode;
  estado?: ReactNode;
  acoes?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn("flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between", className)}
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{titulo}</h1>
          {estado}
        </div>
        {descricao ? <p className="max-w-2xl text-sm text-text-muted">{descricao}</p> : null}
      </div>
      {acoes ? <div className="flex shrink-0 flex-wrap items-center gap-2">{acoes}</div> : null}
    </header>
  );
}
