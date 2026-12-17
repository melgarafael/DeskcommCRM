import * as React from "react";

import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Campo de formulário: rótulo, controle, descrição e erro numa coluna só.
 *
 * Até aqui cada tela montava isso à mão (`Label` + `Input` com `mt-2` + `<p>`), e
 * dois problemas nasciam da repetição:
 *
 *   1. Num grid de campos, o rótulo que quebra em duas linhas empurra o controle
 *      para baixo e os inputs da mesma fileira ficam em alturas diferentes.
 *      `FieldRow` resolve com subgrid: rótulo, controle e descrição de todas as
 *      colunas dividem as mesmas linhas.
 *   2. Botão ao lado de input com texto de ajuda embaixo alinhava pelo fim do
 *      bloco (`items-end`), não pelo input. `InputAction` põe o botão na linha do
 *      controle.
 *
 * O controle recebe `id`, `aria-describedby` e `aria-invalid` do próprio campo,
 * então rótulo e mensagens ficam ligados sem o chamador nomear nenhum id.
 */

export interface PropsDoControle {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

type Controle = React.ReactElement | ((props: PropsDoControle) => React.ReactNode);

function juntarIds(...ids: Array<string | undefined | false | null>): string | undefined {
  const lista = ids.filter(Boolean).join(" ");
  return lista || undefined;
}

/** Ids e props de ligação entre rótulo, controle, descrição e erro. */
function useLigacao(
  idDoCampo: string | undefined,
  controle: Controle,
  temDescricao: boolean,
  temErro: boolean,
) {
  const gerado = React.useId();
  const idDoFilho = React.isValidElement<{ id?: string }>(controle) ? controle.props.id : undefined;
  const id = idDoCampo ?? idDoFilho ?? `campo-${gerado}`;
  // O erro toma o lugar da descrição na tela; apontar para a descrição ausente
  // deixaria uma referência pendente no aria-describedby.
  const idDescricao = temDescricao && !temErro ? `${id}-descricao` : undefined;
  const idErro = temErro ? `${id}-erro` : undefined;
  return { id, idDescricao, idErro };
}

function renderizarControle(
  controle: Controle,
  { id, idDescricao, idErro }: { id: string; idDescricao?: string; idErro?: string },
): React.ReactNode {
  const props: PropsDoControle = {
    id,
    "aria-describedby": juntarIds(idDescricao, idErro),
    ...(idErro ? { "aria-invalid": true as const } : {}),
  };
  if (typeof controle === "function") return controle(props);
  const doFilho = controle.props as { "aria-describedby"?: string };
  return React.cloneElement(controle as React.ReactElement<Record<string, unknown>>, {
    ...props,
    "aria-describedby": juntarIds(props["aria-describedby"], doFilho["aria-describedby"]),
  });
}

export function FieldDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p className={cn("text-xs text-text-muted", className)} {...props} />;
}

export function FieldError({ className, ...props }: React.ComponentProps<"p">) {
  return <p role="alert" className={cn("text-xs text-error-fg", className)} {...props} />;
}

/**
 * Com `children` em função o `id` é OBRIGATÓRIO: a função recebe o id do campo e
 * quem a escreve tem de usá-lo, mas o id estável (o que testes, âncoras e
 * `htmlFor` de fora conhecem) tem de ser escolhido por quem migra, não gerado
 * em silêncio — foi assim que `#timezone`, `#role` e o id do roteador se
 * perderam na primeira migração.
 */
type LigacaoDoControle =
  | { children: React.ReactElement; id?: string }
  | { children: (props: PropsDoControle) => React.ReactNode; id: string };

interface FieldBaseProps {
  /** Texto do rótulo. Sem ele o campo não renderiza `<label>`. */
  label?: React.ReactNode;
  /** Ajuda abaixo do controle. */
  description?: React.ReactNode;
  /** Mensagem de erro abaixo do controle; marca o controle como inválido. */
  error?: React.ReactNode;
  className?: string;
  labelClassName?: string;
}

/**
 * `children` é o controle: um elemento (`<Input />`, recebe `id`/`aria-*` por
 * clonagem; sem `id`, vale o do elemento ou um gerado) ou uma função, para
 * controles que repassam as props a um filho interno (`SelectTrigger`); nesse
 * caso o `id` do campo é obrigatório.
 */
export type FieldProps = FieldBaseProps & LigacaoDoControle;

/**
 * Dentro de `FieldRow`, a partir de `sm`, o campo vira subgrid de 3 linhas
 * (rótulo, controle, descrição/erro) e compartilha as linhas do pai.
 */
export function Field({
  label,
  description,
  error,
  id: idDoCampo,
  className,
  labelClassName,
  children,
}: FieldProps) {
  const temErro = Boolean(error);
  const temDescricao = Boolean(description);
  const { id, idDescricao, idErro } = useLigacao(idDoCampo, children, temDescricao, temErro);
  return (
    <div data-slot="field" className={cn("grid min-w-0 content-start gap-2", className)}>
      {label ? (
        <Label htmlFor={id} className={cn("self-end", labelClassName)}>
          {label}
        </Label>
      ) : (
        // Marcador de posição: só existe para o controle cair na 2ª linha do
        // subgrid. Nasce `hidden` (fora de uma `FieldRow` ele seria uma linha
        // fantasma, 8px de `gap`); a `FieldRow` o exibe de `sm`/`md` em diante.
        <span aria-hidden="true" data-slot="field-vazio" className="hidden" />
      )}
      {renderizarControle(children, { id, idDescricao, idErro })}
      {temErro ? (
        <FieldError id={idErro}>{error}</FieldError>
      ) : temDescricao ? (
        <FieldDescription id={idDescricao}>{description}</FieldDescription>
      ) : null}
    </div>
  );
}

// Classes LITERAIS por breakpoint: o Tailwind só gera o que lê escrito inteiro.
const FIELDROW = {
  sm: {
    colunas: {
      1: "sm:grid-cols-1",
      2: "sm:grid-cols-2",
      3: "sm:grid-cols-3",
      4: "sm:grid-cols-4",
    },
    subgrid:
      "sm:*:data-[slot=field]:row-span-3 sm:*:data-[slot=field]:grid-rows-subgrid sm:*:data-[slot=field]:gap-y-[normal] sm:*:data-[slot=field]:*:data-[slot=field-vazio]:block",
  },
  md: {
    colunas: {
      1: "md:grid-cols-1",
      2: "md:grid-cols-2",
      3: "md:grid-cols-3",
      4: "md:grid-cols-4",
    },
    subgrid:
      "md:*:data-[slot=field]:row-span-3 md:*:data-[slot=field]:grid-rows-subgrid md:*:data-[slot=field]:gap-y-[normal] md:*:data-[slot=field]:*:data-[slot=field-vazio]:block",
  },
} as const;

export interface FieldRowProps extends React.ComponentProps<"div"> {
  /** Número de colunas a partir do breakpoint `desde`. Abaixo dele é uma só. Padrão: 2. */
  cols?: keyof (typeof FIELDROW)["sm"]["colunas"];
  /** Breakpoint em que as colunas (e o subgrid) começam. Padrão: `sm`. */
  desde?: keyof typeof FIELDROW;
}

/**
 * Fileira de `Field`s que dividem as mesmas linhas (subgrid) a partir de `desde`.
 *
 * O subgrid é aplicado daqui, só aos `Field` que são filhos DIRETOS da fileira
 * (`*:data-[slot=field]`). Um `Field` sozinho, fora de uma `FieldRow`, não pode
 * virar subgrid: sem grade no pai as linhas colapsam e o `gap-y` vira 0, e o
 * rótulo cola no controle. Os marcadores de posição do `Field` (campo sem
 * rótulo) só aparecem aqui, quando precisam ocupar a linha do rótulo.
 */
export function FieldRow({ cols = 2, desde = "sm", className, ...props }: FieldRowProps) {
  const estilo = FIELDROW[desde];
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-x-4 gap-y-2",
        estilo.subgrid,
        estilo.colunas[cols],
        className,
      )}
      {...props}
    />
  );
}

export type InputActionProps = FieldBaseProps &
  LigacaoDoControle & {
    /** O botão (ou link) que acompanha o campo. */
    action: React.ReactNode;
  };

/**
 * Campo com ação ao lado: o botão fica na linha do controle, com o mesmo topo e a
 * mesma altura do input; descrição e erro ocupam a largura toda embaixo. Abaixo
 * de `sm` o botão desce para baixo do input, com a largura inteira.
 */
export function InputAction({
  label,
  description,
  error,
  id: idDoCampo,
  className,
  labelClassName,
  action,
  children,
}: InputActionProps) {
  const temErro = Boolean(error);
  const temDescricao = Boolean(description);
  const { id, idDescricao, idErro } = useLigacao(idDoCampo, children, temDescricao, temErro);
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-1 content-start gap-x-3 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]",
        className,
      )}
    >
      {label ? (
        <Label htmlFor={id} className={cn("sm:col-span-2", labelClassName)}>
          {label}
        </Label>
      ) : null}
      {renderizarControle(children, { id, idDescricao, idErro })}
      <div className="flex sm:self-stretch max-sm:[&>*]:w-full sm:[&>*]:h-full!">{action}</div>
      {temErro ? (
        <FieldError id={idErro} className="sm:col-span-2">
          {error}
        </FieldError>
      ) : temDescricao ? (
        <FieldDescription id={idDescricao} className="sm:col-span-2">
          {description}
        </FieldDescription>
      ) : null}
    </div>
  );
}
