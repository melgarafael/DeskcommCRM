import * as React from "react";

import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Checkbox e radio nativos, na cor da marca (`accent-color` pelo token do accent,
 * que acompanha o tema e a marca da instalação) e com foco visível de 2px.
 *
 * `CheckboxField`/`RadioField` resolvem o rótulo de várias linhas: a caixa vive
 * numa célula com a altura de UMA linha do rótulo (`h-[1lh]`, `items-center`),
 * então fica centralizada na primeira linha em vez de boiar no meio do texto.
 * A descrição entra embaixo do rótulo, na coluna do texto.
 */

const CLASSES_DO_CONTROLE = cn(
  "size-4 shrink-0 cursor-pointer",
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
  "disabled:cursor-not-allowed disabled:opacity-55",
);

const Checkbox = React.forwardRef<HTMLInputElement, Omit<React.ComponentProps<"input">, "type">>(
  ({ className, ...props }, ref) => (
    <input ref={ref} type="checkbox" className={cn(CLASSES_DO_CONTROLE, className)} {...props} />
  ),
);
Checkbox.displayName = "Checkbox";

const Radio = React.forwardRef<HTMLInputElement, Omit<React.ComponentProps<"input">, "type">>(
  ({ className, ...props }, ref) => (
    <input ref={ref} type="radio" className={cn(CLASSES_DO_CONTROLE, className)} {...props} />
  ),
);
Radio.displayName = "Radio";

export interface EscolhaFieldProps extends Omit<
  React.ComponentProps<"input">,
  "type" | "children"
> {
  /** Texto do rótulo (clicável: marca o controle). */
  label: React.ReactNode;
  /** Ajuda embaixo do rótulo. */
  description?: React.ReactNode;
  /** Classe do contêiner (a grade). */
  className?: string;
  /** Classe do `<label>`. */
  labelClassName?: string;
}

function EscolhaBase({
  tipo,
  inputRef,
  label,
  description,
  className,
  labelClassName,
  id: idDado,
  "aria-describedby": descritoPor,
  ...resto
}: EscolhaFieldProps & { tipo: "checkbox" | "radio"; inputRef: React.Ref<HTMLInputElement> }) {
  const gerado = React.useId();
  const id = idDado ?? `escolha-${gerado}`;
  const idDescricao = description ? `${id}-descricao` : undefined;
  const ligados = [idDescricao, descritoPor].filter(Boolean).join(" ") || undefined;
  const Controle = tipo === "checkbox" ? Checkbox : Radio;
  return (
    <div
      className={cn(
        // `relative` + o `::after` do rótulo (abaixo): a área clicável cobre a
        // linha inteira. `max-md:min-h-11`: 44px de alvo de toque no celular;
        // `content-center` centraliza o bloco de linhas nessa altura.
        "relative grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 text-sm leading-snug max-md:min-h-11 max-md:content-center",
        "has-disabled:cursor-not-allowed has-disabled:opacity-55",
        className,
      )}
    >
      <span className="flex h-[1lh] items-center">
        <Controle
          ref={inputRef}
          id={id}
          {...resto}
          aria-describedby={ligados}
          className="disabled:cursor-not-allowed disabled:opacity-100"
        />
      </span>
      <Label
        htmlFor={id}
        className={cn(
          // `text-[length:inherit]`: o tamanho é o do contêiner (`text-xs` no
          // `className` do campo vale também para o rótulo), não o `text-sm` do Label.
          "cursor-pointer text-[length:inherit] leading-[inherit] font-normal",
          "max-md:after:absolute max-md:after:inset-0 max-md:after:content-['']",
          // A camada de toque fica por cima do conteúdo do rótulo; links e botões
          // dentro dele (ex.: «Termos de Uso») sobem acima dela para continuarem clicáveis.
          "max-md:[&_:is(a,button)]:relative max-md:[&_:is(a,button)]:z-10",
          labelClassName,
        )}
      >
        {label}
      </Label>
      {description ? (
        <p id={idDescricao} className="col-start-2 text-xs text-text-muted">
          {description}
        </p>
      ) : null}
    </div>
  );
}

const CheckboxField = React.forwardRef<HTMLInputElement, EscolhaFieldProps>((props, ref) => (
  <EscolhaBase {...props} tipo="checkbox" inputRef={ref} />
));
CheckboxField.displayName = "CheckboxField";

const RadioField = React.forwardRef<HTMLInputElement, EscolhaFieldProps>((props, ref) => (
  <EscolhaBase {...props} tipo="radio" inputRef={ref} />
));
RadioField.displayName = "RadioField";

export { Checkbox, CheckboxField, Radio, RadioField };
