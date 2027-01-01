import type { ReactNode } from "react";

import { CheckCircle, Info, Warning, XCircle } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/**
 * AVISO — a única caixa de recado dentro de uma tela.
 *
 * Existe porque cada tela pintava a sua (`bg-blue-50`, `border-amber-300/60`,
 * `bg-muted/30`), e metade delas sumia no tema escuro. Aqui a cor sai dos tokens
 * semânticos, então claro, escuro e marca própria funcionam sem ninguém lembrar.
 *
 * Posição: ACIMA daquilo que ele condiciona. Aviso que muda a decisão de salvar
 * vem antes do campo, nunca depois do botão.
 *
 * Não é o lugar do estado de uma peça ("em uso", "não configurado") — isso é
 * `Badge` — nem da faixa que atravessa todas as telas — isso é `AvisoFechavel`.
 */
export type TomDoAviso = "info" | "atencao" | "erro" | "sucesso";

const TOM = {
  info: { caixa: "bg-info-bg", icone: "text-info-fg", Icone: Info },
  atencao: { caixa: "bg-warning-bg", icone: "text-warning-fg", Icone: Warning },
  erro: { caixa: "bg-error-bg", icone: "text-error-fg", Icone: XCircle },
  sucesso: { caixa: "bg-success-bg", icone: "text-success-fg", Icone: CheckCircle },
} as const;

export function Aviso({
  tom = "info",
  titulo,
  acao,
  children,
  className,
  ...resto
}: {
  tom?: TomDoAviso;
  titulo?: ReactNode;
  /** Botão ou link que resolve o que o aviso diz. */
  acao?: ReactNode;
  children?: ReactNode;
  className?: string;
  id?: string;
  "data-testid"?: string;
}) {
  const { caixa, icone, Icone } = TOM[tom];
  return (
    <div
      role={tom === "erro" ? "alert" : "status"}
      className={cn("flex items-start gap-3 rounded-lg p-4 text-sm text-text", caixa, className)}
      {...resto}
    >
      <Icone size={18} weight="fill" aria-hidden className={cn("mt-px shrink-0", icone)} />
      <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
        {titulo ? <p className="font-medium">{titulo}</p> : null}
        {children ? <div className="space-y-2 leading-relaxed">{children}</div> : null}
        {acao ? <div className="pt-1">{acao}</div> : null}
      </div>
    </div>
  );
}
