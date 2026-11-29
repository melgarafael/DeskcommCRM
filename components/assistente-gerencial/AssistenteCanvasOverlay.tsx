"use client";
import { useT } from "@/hooks/i18n/useT";
/* eslint-disable react-hooks/refs -- O hook expõe estado e callbacks; suas refs só são lidas em eventos de arraste. */
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ArrowSquareOut } from "@/lib/ui/icons";
import type { JanelaAssistenteCanvas } from "./useJanelaAssistenteCanvas";
import { AssistenteJanelaCabecalho, classeJanelaAssistente } from "./AssistenteJanelaVisual";

/** Posicionamento comum da conversa sobre os três canvases. */
export function AssistenteCanvasOverlay({
  historico,
  composer,
  janela,
  tituloJanela,
}: {
  historico?: ReactNode;
  composer: ReactNode;
  janela?: JanelaAssistenteCanvas;
  tituloJanela?: string;
}) {
  const t = useT();
  if (janela?.aberta)
    return (
      <div
        ref={janela.registrarPainel}
        className={classeJanelaAssistente}
        style={
          janela.posicao === null
            ? { bottom: "9.5rem", right: "1.5rem" }
            : { left: janela.posicao.x, top: janela.posicao.y }
        }
        role="dialog"
        aria-label={tituloJanela ?? t("Janela do assistente")}
      >
        <AssistenteJanelaCabecalho
          titulo={tituloJanela ?? t("Assistente")}
          onIniciarArraste={janela.iniciarArraste}
          onExpandir={janela.alternar}
        />
        <div className="flex min-h-0 flex-1 flex-col bg-surface-elevated">
          {historico}
          <div className="mt-auto px-2 pt-2 pb-3">{composer}</div>
        </div>
      </div>
    );
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 px-3 sm:bottom-5 sm:px-5">
      <div className={`pointer-events-auto mx-auto w-full ${larguraConversaAssistente}`}>
        {historico}
        {composer}
      </div>
    </div>
  );
}

/** A ação de janela pertence ao cabeçalho da conversa, não ao campo de escrita. */
export function BotaoJanelaAssistente({ janela }: { janela?: JanelaAssistenteCanvas }) {
  const t = useT();
  if (!janela || janela.aberta) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="shrink-0 gap-1 text-text-muted"
      onClick={janela.alternar}
      aria-label={t("Abrir assistente em janela flutuante")}
      title={t("Abrir em janela")}
    >
      <ArrowSquareOut size={16} aria-hidden />
      <span className="hidden sm:inline">{t("Janela")}</span>
    </Button>
  );
}

export const classeHistoricoCanvas =
  "mb-3 flex max-h-[38vh] flex-col overflow-hidden rounded-xl border border-border bg-card text-sm shadow-lg";
export const classeHistoricoJanela =
  "mb-0 min-h-0 max-h-none flex-1 rounded-none border-0 bg-surface-elevated shadow-none";
/** Largura comum do campo e do histórico nos três canvases (75% dos 680px anteriores). */
export const larguraConversaAssistente = "max-w-[510px]";
