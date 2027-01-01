"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { cn } from "@/lib/utils";

/**
 * A BARRA DE FILTROS de toda lista: busca primeiro, filtros depois, "Limpar
 * filtros" por último e só quando há o que limpar.
 *
 * Os controles usam o tamanho padrão do `Input` e do `Select`. Nada de `h-8
 * text-xs` por tela: abaixo de 16px o iPhone dá zoom ao focar, e filtro de altura
 * diferente em cada lista é o que fazia o painel parecer feito de pedaços.
 */
export function BarraDeFiltros({
  children,
  onLimpar,
  empilhada = false,
  className,
}: {
  children: ReactNode;
  /** Presente só quando há filtro aplicado. */
  onLimpar?: (() => void) | false;
  /** Coluna estreita (lista lateral): um controle por linha em qualquer largura. */
  empilhada?: boolean;
  className?: string;
}) {
  const t = useT();
  return (
    <div
      role="search"
      className={cn(
        "flex flex-col gap-3",
        !empilhada && "sm:flex-row sm:flex-wrap sm:items-center",
        className,
      )}
    >
      {children}
      {onLimpar ? (
        <Button
          type="button"
          variant="ghost"
          onClick={onLimpar}
          className={cn(empilhada && "self-start")}
        >
          {t("Limpar filtros")}
        </Button>
      ) : null}
    </div>
  );
}

/** O valor de "sem filtro" — o Radix não aceita string vazia. */
const TODOS = "__todos__";

/** Um filtro de escolha única. `todos` é o texto da opção sem filtro. */
export function FiltroDeLista<V extends string>({
  rotulo,
  todos,
  valor,
  opcoes,
  onTrocar,
  className,
}: {
  /** Nome acessível, já traduzido ("Filtrar por status"). */
  rotulo: string;
  /** Já traduzido. Ausente = o filtro não tem opção vazia. */
  todos?: string;
  valor: V | undefined;
  /** Rótulos já traduzidos. */
  opcoes: readonly { valor: V; rotulo: string }[];
  onTrocar: (valor: V | undefined) => void;
  className?: string;
}) {
  return (
    <Select
      value={valor ?? TODOS}
      onValueChange={(v) => onTrocar(v === TODOS ? undefined : (v as V))}
    >
      <SelectTrigger className={cn("sm:w-52", className)} aria-label={rotulo}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {todos ? <SelectItem value={TODOS}>{todos}</SelectItem> : null}
        {opcoes.map((o) => (
          <SelectItem key={o.valor} value={o.valor}>
            {o.rotulo}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
