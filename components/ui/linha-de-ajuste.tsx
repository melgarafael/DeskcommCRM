import type { ReactNode } from "react";

import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * GRUPO DE AJUSTES e LINHA DE AJUSTE — como se desenha qualquer coisa que se liga,
 * se escolhe ou se consulta numa tela de configuração.
 *
 * Um cartão por assunto, linhas separadas por fio. Cartão dentro de cartão
 * (`rounded-lg border p-4` em cada linha) dobrava as bordas e fazia a mesma tela
 * ter três desenhos diferentes para a mesma coisa.
 */
export function GrupoDeAjustes({
  titulo,
  descricao,
  children,
  rodape,
  className,
  ...resto
}: {
  titulo?: ReactNode;
  descricao?: ReactNode;
  children: ReactNode;
  /** Erro de gravação, observação que vale para o grupo inteiro. */
  rodape?: ReactNode;
  className?: string;
  id?: string;
  "data-testid"?: string;
}) {
  return (
    <Card className={cn("overflow-hidden p-0", className)} {...resto}>
      {titulo || descricao ? (
        <div className="space-y-1 border-b border-border px-5 py-4">
          {titulo ? <h2 className="text-base font-semibold">{titulo}</h2> : null}
          {descricao ? <p className="max-w-3xl text-sm text-text-muted">{descricao}</p> : null}
        </div>
      ) : null}
      <div className="divide-y divide-border">{children}</div>
      {rodape ? (
        <div className="space-y-2 border-t border-border px-5 py-4 text-sm">{rodape}</div>
      ) : null}
    </Card>
  );
}

/**
 * Rótulo e explicação à esquerda, estado e controle à direita. No celular o
 * controle largo (`larguraDoControle`) desce; o interruptor continua ao lado.
 */
export function LinhaDeAjuste({
  rotulo,
  htmlFor,
  descricao,
  estado,
  controle,
  controleLargo = false,
  children,
  className,
  ...resto
}: {
  rotulo: ReactNode;
  /** Id do controle. Sem ele o rótulo é só texto (linha de consulta). */
  htmlFor?: string;
  descricao?: ReactNode;
  /** `Badge` com a situação atual. */
  estado?: ReactNode;
  controle?: ReactNode;
  /** Select ou botão com texto: no celular ocupa a linha de baixo. */
  controleLargo?: boolean;
  children?: ReactNode;
  className?: string;
  id?: string;
  "data-testid"?: string;
  "data-recurso"?: string;
}) {
  return (
    <div
      className={cn(
        "flex scroll-mt-4 gap-4 px-5 py-4 target:bg-accent-soft",
        controleLargo
          ? "flex-col sm:flex-row sm:items-start sm:justify-between"
          : "items-start justify-between",
        className,
      )}
      {...resto}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {htmlFor ? (
            <Label htmlFor={htmlFor} className="leading-5">
              {rotulo}
            </Label>
          ) : (
            <p className="text-sm leading-5 font-medium">{rotulo}</p>
          )}
          {estado}
        </div>
        {descricao ? <div className="max-w-3xl text-sm text-text-muted">{descricao}</div> : null}
        {children}
      </div>
      {controle ? <div className="flex shrink-0 items-center gap-2">{controle}</div> : null}
    </div>
  );
}
