"use client";
import { useT } from "@/hooks/i18n/useT";
import { useEffect, useLayoutEffect } from "react";
import type { EspacoStudioEntrada } from "@/lib/assistente-gerencial/studio/espaco-salvo";
import { useAssistenteHistorico } from "../AssistenteHistorico";
import { HistoricoCanvasAviso } from "../HistoricoCanvasAviso";
import { useHistoricoCanvas } from "../useHistoricoCanvas";
import { Button } from "@/components/ui/button";
import { ArrowSquareOut, ChatCircle, EyeSlash } from "@/lib/ui/icons";
import { AssistenteChat } from "../AssistenteChat";
import { CanvasMapaMental } from "./CanvasMapaMental";
import { MapaFerramentas } from "./MapaFerramentas";
import { useMapaSessao } from "./MapaSessao";
import { AssistenteFlutuante } from "../AssistenteFlutuante";

/** O canvas é a superfície permanente de /app/assistente, e não um segundo modo de tela. */
export function AssistenteEspacoVisual({
  espaco,
}: {
  espaco: (EspacoStudioEntrada & { id: string; updated_at: string }) | null;
}) {
  const t = useT();
  const mapa = useMapaSessao();
  const { mensagens, setMensagens, setHistoricoPronto } = useAssistenteHistorico();
  const { pronto, erroHistorico, tentarNovamente } = useHistoricoCanvas(
    "studio",
    espaco?.id ?? null,
    mensagens,
    setMensagens,
  );
  useLayoutEffect(() => {
    setHistoricoPronto(pronto);
    return () => setHistoricoPronto(true);
  }, [pronto, setHistoricoPronto]);
  const { carregarEspaco } = mapa;
  useLayoutEffect(() => {
    carregarEspaco(espaco?.id ?? null, espaco ?? undefined);
    if (!espaco) setMensagens([]);
  }, [carregarEspaco, espaco, setMensagens]);
  useEffect(() => () => setMensagens([]), [setMensagens]);
  const janelaFlutuante = mapa.modoConversa === "flutuante";
  const mensagensOcultas = mapa.modoConversa === "oculta";

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* Sempre montado: zoom, posições e nós não reiniciam ao alternar a conversa. */}
      <CanvasMapaMental />
      <MapaFerramentas />
      {erroHistorico && (
        <div className="absolute inset-x-4 bottom-28 z-40 mx-auto max-w-lg">
          <HistoricoCanvasAviso erro={erroHistorico} onTentarNovamente={tentarNovamente} />
        </div>
      )}
      {!janelaFlutuante && <AssistenteChat sobreMapa ocultarMensagens={mensagensOcultas} />}
      {janelaFlutuante && <AssistenteFlutuante />}
      <div
        className="pointer-events-auto absolute top-4 right-4 z-30 flex items-center gap-1 rounded-lg border border-border bg-surface p-1 shadow-xs sm:top-10 sm:right-10"
        role="toolbar"
        aria-label={t("Exibição da conversa no canvas")}
      >
        <Button
          type="button"
          variant={mapa.modoConversa === "sobreposta" ? "secondary" : "ghost"}
          size="sm"
          className="min-h-9 gap-1.5 px-2"
          aria-label={t("Mostrar mensagens sobre o mapa")}
          aria-pressed={mapa.modoConversa === "sobreposta"}
          onClick={() => mapa.setModoConversa("sobreposta")}
        >
          <ChatCircle aria-hidden />
          <span className="hidden xl:inline">{t("Conversa")}</span>
        </Button>
        <Button
          type="button"
          variant={mensagensOcultas ? "secondary" : "ghost"}
          size="sm"
          className="min-h-9 gap-1.5 px-2"
          aria-label={t("Ocultar mensagens e manter o campo de escrita")}
          aria-pressed={mensagensOcultas}
          onClick={() => mapa.setModoConversa("oculta")}
        >
          <EyeSlash aria-hidden />
          <span className="hidden xl:inline">{t("Só campo")}</span>
        </Button>
        <Button
          type="button"
          variant={janelaFlutuante ? "secondary" : "ghost"}
          size="sm"
          className="min-h-9 gap-1.5 px-2"
          aria-label={t("Mover conversa para janela flutuante")}
          aria-pressed={janelaFlutuante}
          onClick={() => mapa.setModoConversa("flutuante")}
        >
          <ArrowSquareOut aria-hidden />
          <span className="hidden xl:inline">{t("Janela")}</span>
        </Button>
      </div>
    </div>
  );
}
