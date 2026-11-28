"use client";
import { useT } from "@/hooks/i18n/useT";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Robot, X } from "@/lib/ui/icons";
import { AssistenteChat } from "./AssistenteChat";
import { classeJanelaAssistente } from "./AssistenteJanelaVisual";
import { useMapaSessaoOpcional } from "./mapa/MapaContexto";

type Posicao = { x: number; y: number };
type Arraste = { pointerId: number; deslocamentoX: number; deslocamentoY: number };
const MARGEM = 8;

function limitar(valor: number, min: number, max: number) {
  return Math.max(min, Math.min(valor, max));
}

/** O painel é movível pela barra superior; o launcher permanece no canto da tela. */
export function AssistenteFlutuante() {
  const t = useT();
  const [posicao, setPosicao] = useState<Posicao | null>(null);
  const [abertoLocal, setAbertoLocal] = useState(false);
  const [, setLadoLocal] = useState<"esquerda" | "direita">("direita");
  const painelRef = useRef<HTMLDivElement>(null);
  const arrasteRef = useRef<Arraste | null>(null);
  const pathname = usePathname() ?? "";
  const mapa = useMapaSessaoOpcional();
  const aberto = mapa?.janelaGerencialAberta ?? abertoLocal;
  const setLadoJanela = mapa?.setLadoJanela ?? setLadoLocal;
  const naPaginaDoAssistente = pathname.startsWith("/app/assistente/");
  const abertoSobreCanvas = naPaginaDoAssistente && mapa?.modoConversa === "flutuante";
  const painelAberto = naPaginaDoAssistente ? abertoSobreCanvas : aberto;

  useEffect(() => {
    function aoMover(event: PointerEvent) {
      const arraste = arrasteRef.current;
      const painel = painelRef.current;
      if (!arraste || event.pointerId !== arraste.pointerId || !painel) return;
      const rect = painel.getBoundingClientRect();
      setLadoJanela(event.clientX < window.innerWidth / 2 ? "esquerda" : "direita");
      setPosicao({
        x: limitar(
          event.clientX - arraste.deslocamentoX,
          MARGEM,
          Math.max(MARGEM, window.innerWidth - rect.width - MARGEM),
        ),
        y: limitar(
          event.clientY - arraste.deslocamentoY,
          MARGEM,
          Math.max(MARGEM, window.innerHeight - rect.height - MARGEM),
        ),
      });
    }
    function aoSoltar(event: PointerEvent) {
      if (arrasteRef.current?.pointerId === event.pointerId) arrasteRef.current = null;
    }
    function aoRedimensionar() {
      const painel = painelRef.current;
      if (!painel) return;
      const rect = painel.getBoundingClientRect();
      setPosicao(
        (anterior) =>
          anterior && {
            x: limitar(
              anterior.x,
              MARGEM,
              Math.max(MARGEM, window.innerWidth - rect.width - MARGEM),
            ),
            y: limitar(
              anterior.y,
              MARGEM,
              Math.max(MARGEM, window.innerHeight - rect.height - MARGEM),
            ),
          },
      );
    }
    window.addEventListener("pointermove", aoMover);
    window.addEventListener("pointerup", aoSoltar);
    window.addEventListener("pointercancel", aoSoltar);
    window.addEventListener("resize", aoRedimensionar);
    return () => {
      window.removeEventListener("pointermove", aoMover);
      window.removeEventListener("pointerup", aoSoltar);
      window.removeEventListener("pointercancel", aoSoltar);
      window.removeEventListener("resize", aoRedimensionar);
    };
  }, [setLadoJanela]);

  function iniciarArraste(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !painelRef.current) return;
    // Botões de reiniciar e expandir continuam acionáveis sem arrastar a janela.
    if (event.target instanceof Element && event.target.closest("button, a, [data-no-drag]"))
      return;
    const rect = painelRef.current.getBoundingClientRect();
    arrasteRef.current = {
      pointerId: event.pointerId,
      deslocamentoX: event.clientX - rect.left,
      deslocamentoY: event.clientY - rect.top,
    };
    event.preventDefault();
  }

  // No follow-up existe um assistente especializado, separado do gerencial.
  // Na página do gerencial, só aparece quando a conversa foi movida para janela.
  if (pathname.startsWith("/app/ai/followups/") || pathname.startsWith("/app/webhooks/automacoes/"))
    return null;
  if (naPaginaDoAssistente && !abertoSobreCanvas) return null;
  return (
    <div
      className="pointer-events-none fixed inset-0 z-50"
      data-testid="assistente-gerencial-flutuante"
    >
      {painelAberto && (
        <div
          ref={painelRef}
          className={classeJanelaAssistente}
          style={
            posicao === null
              ? { bottom: "9.5rem", right: "1.5rem" }
              : { left: posicao.x, top: posicao.y }
          }
        >
          <AssistenteChat
            compacto
            onIniciarArraste={iniciarArraste}
            onExpandir={
              naPaginaDoAssistente ? () => mapa?.setModoConversa("sobreposta") : undefined
            }
            onFechar={naPaginaDoAssistente ? () => mapa?.setModoConversa("oculta") : undefined}
          />
        </div>
      )}
      {!naPaginaDoAssistente && (
        <div className="pointer-events-auto fixed right-4 bottom-24 md:right-6">
          <Button
            type="button"
            variant={aberto ? "secondary" : "primary"}
            size="default"
            className={
              aberto ? "h-11 w-11 rounded-full p-0 shadow-md" : "h-11 rounded-full px-3 shadow-md"
            }
            aria-label={aberto ? t("Fechar Assistente do CRM") : t("Abrir Assistente do CRM")}
            title={aberto ? t("Fechar Assistente do CRM") : t("Abrir Assistente do CRM")}
            aria-expanded={aberto}
            onClick={() => {
              if (aberto) arrasteRef.current = null;
              if (mapa) mapa.setJanelaGerencialAberta((anterior) => !anterior);
              else setAbertoLocal((anterior) => !anterior);
            }}
          >
            {aberto ? <X size={20} aria-hidden /> : <Robot size={20} aria-hidden />}
            {!aberto && <span className="hidden sm:inline">{t("Assistente do CRM")}</span>}
          </Button>
        </div>
      )}
    </div>
  );
}
