"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import { useT } from "@/hooks/i18n/useT";

const Dialog = DialogPrimitive.Root;

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      // `ds-cortina` no lugar de `animate-in`/`fade-in-0`: aquelas classes vêm
      // do plugin `tailwindcss-animate`, que nunca foi instalado neste repo, e
      // classe inexistente no Tailwind não gera CSS nem erro. A régua está em
      // `app/globals.css`.
      "ds-cortina fixed inset-0 z-50 bg-black/80",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    disableCloseButton?: boolean;
  }
>(({ className, children, disableCloseButton, ...props }, ref) => {
  const t = useT();
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          // `ds-modal` no lugar das OITO classes de animação que estavam aqui
          // (`animate-in`, `fade-in-0`, `zoom-in-95`, `slide-in-from-left-1/2`,
          // `slide-in-from-top-[48%]` e as irmãs de saída). Todas vinham do
          // plugin `tailwindcss-animate`, que nunca foi instalado neste repo:
          // elas não geravam CSS nem erro, e os ~27 diálogos do produto abriam
          // de um quadro para o outro com o build verde.
          //
          // Saiu também o `duration-200`: era duração de TRANSIÇÃO, e aqui não
          // havia transição nenhuma para durar.
          //
          // ⚠️ `translate-x-[-50%] translate-y-[-50%]` FICAM. É a centralização,
          // e ela não pode depender da animação rodar. Os keyframes de
          // `ds-modal` animam a mesma propriedade `translate` e terminam no
          // mesmo `-50% -50%`, então o modal nunca sai do centro — o porquê
          // inteiro está no bloco do modal em `app/globals.css`.
          // `grid-cols-[minmax(0,1fr)]` e `[&>*]:min-w-0`: sem isso a coluna
          // implícita do grid é `auto` e cresce até o `min-content` de um filho
          // largo (lista de contatos, seletor de modelo), e o diálogo passa a
          // rolar para o lado no celular (#6269). `overflow-x-hidden` e
          // `[touch-action:pan-y_pinch-zoom]` deixam ao dedo só a rolagem
          // vertical e o zoom de pinça (o app permite zoom; sem `pinch-zoom`
          // a pinça que começa no diálogo não amplia a tela); o
          // `translate-x/y-[-50%]` continua sendo a centralização.
          "ds-modal fixed top-[50%] left-[50%] z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-lg translate-x-[-50%] translate-y-[-50%] grid-cols-[minmax(0,1fr)] gap-4 overflow-x-hidden overflow-y-auto overscroll-contain border bg-background p-6 shadow-lg [touch-action:pan-y_pinch-zoom] sm:rounded-lg [&>*]:min-w-0",
          className,
        )}
        {...props}
      >
        {children}
        {/*
          44px de alvo sem mover o ícone um pixel: `p-3.5` dá uma caixa de 44px
          em volta do ícone de 16px, e `-m-3.5` puxa a caixa de volta para que a
          borda do X continue a 16px do canto. Piso de toque do princípio 4 de
          `docs/design-system/screen-flow/07-responsive-strategy.md`, sem
          redesenhar os ~27 diálogos. `lg:m-0 lg:p-0` devolve o desktop idêntico.
        */}
        <DialogPrimitive.Close
          disabled={disableCloseButton}
          className="absolute top-4 right-4 -m-3.5 rounded-sm p-3.5 opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-accent data-[state=open]:text-muted-foreground lg:m-0 lg:p-0"
        >
          <X className="h-4 w-4" />
          <span className="sr-only">{t("Fechar")}</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

/** `px-6` (e `sm:pr-6`) reserva a faixa do X, que é `absolute` e cobria título comprido. */
const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col space-y-1.5 px-6 text-center sm:pr-6 sm:pl-0 sm:text-left", className)} {...props} />
);
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    // `gap-2` e não `sm:space-x-2`: o espaço vale também na coluna do celular,
    // onde os botões ficavam encostados um no outro.
    className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
    {...props}
  />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    // `overflow-wrap:anywhere` e não `break-words`: o título pode trazer um
    // identificador sem espaço (o nome técnico da sessão do canal, `org_0d20…_f0c0…`), e só
    // o `anywhere` reduz a largura mínima do item — com `break-word` o grid do
    // modal ainda alarga até caber a palavra inteira, e o texto sai cortado.
    // `leading-tight` porque, quebrando, `leading-none` encosta as linhas.
    className={cn(
      "text-lg leading-tight font-semibold tracking-tight [overflow-wrap:anywhere]",
      className,
    )}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
