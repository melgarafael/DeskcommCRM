"use client";
import { useT } from "@/hooks/i18n/useT";
import type { PointerEventHandler } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ArrowSquareOut, ArrowsClockwise, X } from "@/lib/ui/icons";

export const classeJanelaAssistente =
  "pointer-events-auto fixed z-50 flex h-[min(630px,calc(100dvh-11rem))] min-h-0 w-[min(390px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl";

export function AssistenteJanelaCabecalho({
  titulo,
  onIniciarArraste,
  onNovaConversa,
  novaConversaDesabilitada,
  onExpandir,
  onFechar,
}: {
  titulo: string;
  onIniciarArraste?: PointerEventHandler<HTMLDivElement>;
  onNovaConversa?: () => void;
  novaConversaDesabilitada?: boolean;
  onExpandir?: () => void;
  onFechar?: () => void;
}) {
  const t = useT();
  return (
    <div
      onPointerDown={onIniciarArraste}
      title={t("Arraste esta barra para mover o assistente")}
      className="flex shrink-0 cursor-grab touch-none items-center justify-between gap-2 border-b border-border bg-card px-3 py-2 select-none active:cursor-grabbing"
    >
      <span className="min-w-0 truncate text-sm font-medium text-text">{titulo}</span>
      <div className="flex shrink-0 items-center gap-1">
        {onNovaConversa && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={novaConversaDesabilitada}
            onClick={onNovaConversa}
            className="text-text-muted"
            title={
              novaConversaDesabilitada
                ? t("Aguarde a resposta antes de iniciar outra conversa")
                : t("Nova conversa")
            }
            aria-label={t("Nova conversa")}
          >
            <ArrowsClockwise size={17} aria-hidden />
          </Button>
        )}
        {onExpandir ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onExpandir}
            aria-label={t("Trazer conversa para a página")}
            className="gap-1.5 px-2 text-text"
            title={t("Trazer conversa para a página")}
          >
            <ArrowSquareOut size={17} aria-hidden />
            <span>{t("Expandir")}</span>
          </Button>
        ) : (
          <Button asChild variant="ghost" size="sm" className="gap-1.5 px-2 text-text">
            <Link
              href="/app/assistente"
              aria-label={t("Expandir assistente para página inteira")}
              title={t("Expandir para página inteira")}
            >
              <ArrowSquareOut size={17} aria-hidden />
              <span>{t("Expandir")}</span>
            </Link>
          </Button>
        )}
        {onFechar && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onFechar}
            aria-label={t("Fechar janela do assistente")}
            className="text-text-muted"
            title={t("Fechar janela")}
          >
            <X size={17} aria-hidden />
          </Button>
        )}
      </div>
    </div>
  );
}
