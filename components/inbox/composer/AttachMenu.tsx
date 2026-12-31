"use client";
import { useRef } from "react";
import { useT } from "@/hooks/i18n/useT";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CalendarDots, CurrencyDollar, FileText, ImageSquare, Plus, Storefront, UserCircle } from "@/lib/ui/icons";

interface Props {
  disabled?: boolean;
  /**
   * A ESCOLHA inteira, não o primeiro arquivo (#4364).
   *
   * O operador pode selecionar vários de uma vez no mesmo gesto — e o arraste já
   * entregava lista à prévia desde a v1.95.0. Receber `File[]` aqui é o que faz
   * o botão cair na MESMA `escolherArquivos` do `onDrop`, sem caminho de envio
   * paralelo: prévia, limite de tamanho e retry continuam um só.
   *
   * O segundo argumento carrega o pedido do menu "Documento" (#6439): o que
   * foi escolhido por ali sai SEMPRE como documento, mesmo sendo foto ou
   * vídeo. Fotos e vídeos, colar e arrastar continuam decidindo pelo tipo.
   */
  onPick: (files: File[], opcoes?: { comoDocumento?: boolean }) => void;
  onPickContact?: () => void;
  onPickProduct?: () => void;
  /**
   * Abre as mensagens agendadas (#4131). O item aparece em qualquer largura:
   * é a porta garantida. O botão de calendário ao lado do Enviar só aparece
   * quando a linha do campo tem largura para ele (container query em
   * MensagensAgendadas.tsx), e o conteúdo deste popover é renderizado fora
   * dessa linha, então não teria como esconder-se pela mesma medida.
   */
  onAgendar?: () => void;
  /** Cobrar o cliente desta conversa: só com a conta de recebimento conectada (ADR-0009). */
  onCobrar?: () => void;
}

/** Menu "+" do composer (padrão WhatsApp): Fotos e vídeos / Documento / Contato. */
export function AttachMenu({ disabled, onPick, onPickContact, onPickProduct, onAgendar, onCobrar }: Props) {
  const t = useT();
  const mediaRef = useRef<HTMLInputElement | null>(null);
  const docRef = useRef<HTMLInputElement | null>(null);

  const handle = (e: React.ChangeEvent<HTMLInputElement>, comoDocumento: boolean) => {
    // `Array.from` antes de esvaziar o input: `e.target.files` é uma lista VIVA,
    // e zerar o `value` logo abaixo a esvazia — a fila leria zero arquivo.
    const files = Array.from(e.target.files ?? []);
    if (files.length) onPick(files, comoDocumento ? { comoDocumento: true } : undefined);
    e.target.value = ""; // permite re-selecionar o mesmo arquivo
  };

  return (
    <>
      {/* Provider LOCAL, como em MessageBubble.tsx: o painel do inbox não tem
          TooltipProvider ancestral e o Radix lança sem ele — o throw derruba a
          árvore inteira, não só a dica. Os wrappers (Provider/Tooltip/Trigger)
          não criam nó nenhum no DOM: quem entra na linha de ações continua
          sendo o mesmo botão size="icon", e a altura dela não muda. */}
      <TooltipProvider delayDuration={200}>
        <Popover>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="shrink-0"
                  aria-label={t("Anexar")}
                  disabled={disabled}
                >
                  <Plus size={18} weight="regular" aria-hidden />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent>{t("Anexar")}</TooltipContent>
          </Tooltip>
          <PopoverContent align="start" side="top" className="w-52 p-1">
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted lg:min-h-0"
              onClick={() => mediaRef.current?.click()}
            >
              <ImageSquare size={18} weight="duotone" className="text-primary" aria-hidden />
              {t("Fotos e vídeos")}
            </button>
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted lg:min-h-0"
              onClick={() => docRef.current?.click()}
            >
              <FileText size={18} weight="duotone" className="text-primary" aria-hidden />
              {t("Documento")}
            </button>
            {onPickContact && (
              <button
                type="button"
                className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted lg:min-h-0"
                onClick={onPickContact}
              >
                <UserCircle size={18} weight="duotone" className="text-primary" aria-hidden />
                {t("Contato")}
              </button>
            )}
            {onPickProduct && (
              <button
                type="button"
                className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted lg:min-h-0"
                onClick={onPickProduct}
              >
                <Storefront size={18} weight="duotone" className="text-primary" aria-hidden />
                {t("Produto do catálogo")}
              </button>
            )}
            {onCobrar && (
              <button
                type="button"
                className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted lg:min-h-0"
                onClick={onCobrar}
              >
                <CurrencyDollar size={18} weight="duotone" className="text-primary" aria-hidden />
                {t("Cobrar")}
              </button>
            )}
            {onAgendar && (
              <button
                type="button"
                className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted lg:min-h-0"
                onClick={onAgendar}
              >
                <CalendarDots size={18} weight="duotone" className="text-primary" aria-hidden />
                {t("Mensagens agendadas")}
              </button>
            )}
          </PopoverContent>
        </Popover>
      </TooltipProvider>
      {/* Os inputs vivem FORA do PopoverContent: o Radix desmonta o conteúdo do
          popover ao fechar, e um input desmontado no meio do clique perde o
          file picker ("nada acontece"). Aqui os refs seguem válidos após o
          fechamento — o .click() síncrono no onClick preserva o user-gesture. */}
      {/* `multiple` nos DOIS: o operador manda vários PDFs (ou várias fotos) de
          uma vez, como já faz arrastando. Sem ele o seletor do sistema só deixa
          marcar um arquivo, e o resto do caminho — lista, prévia, envio em
          sequência — nunca é exercitado por este gesto. */}
      <input
        ref={mediaRef}
        type="file"
        multiple
        accept="image/*,video/*"
        className="hidden"
        onChange={(e) => handle(e, false)}
      />
      {/* Sem `accept`: o Documento aceita QUALQUER arquivo, como no WhatsApp
          (#6439) — fotos e vídeos inclusive, que saem por `sendFile` como
          documento. A única recusa que sobra (executáveis/conteúdo ativo) é a
          lista curta do servidor, em `validateOutboundMedia`. */}
      <input
        ref={docRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => handle(e, true)}
      />
    </>
  );
}
