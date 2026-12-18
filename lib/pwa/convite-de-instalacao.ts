"use client";

import { useEffect, useState } from "react";

import { ensureNotifyServiceWorker } from "@/lib/notifications/service_worker";
import { estadoDoApp, type AmbienteDoAparelho, type EstadoDoApp } from "./estado-da-instalacao";
import { usePedidoDeInstalacao } from "./pedido-de-instalacao";

export type Aparelho = Omit<AmbienteDoAparelho, "temPedido">;

interface NavegadorComExtras {
  readonly standalone?: boolean;
  readonly userAgentData?: { readonly mobile?: boolean };
}

/** Lido depois de montar: o servidor não conhece aparelho, navegador nem endereço. */
export async function lerAparelho(): Promise<Aparelho> {
  const seguro = window.isSecureContext;
  // Registrar é também a prova: https com certificado não reconhecido recusa.
  const registro = seguro ? await ensureNotifyServiceWorker() : null;
  const extras = navigator as Navigator & NavegadorComExtras;
  return {
    seguro,
    swOk: registro !== null,
    standalone:
      window.matchMedia("(display-mode: standalone)").matches || extras.standalone === true,
    ua: navigator.userAgent,
    plataforma: navigator.platform,
    toques: navigator.maxTouchPoints,
    celularPelaDica: extras.userAgentData?.mobile === true,
    dedo: window.matchMedia("(pointer: coarse)").matches,
  };
}

/**
 * O que o item "Instalar o aplicativo" do menu do usuário faz (ADR-0006, F5):
 *  - `pedido`: o navegador já ofereceu a instalação — o clique abre o diálogo dele;
 *  - `passos`: o iPhone não tem diálogo — o clique leva à tela com o passo a passo;
 *  - `null`: não há o que oferecer, e o item não aparece.
 *
 * Só nos três estados em que há uma ação direta. Nos demais (já instalado,
 * navegador embutido, sem https, Android sem botão, computador sem pedido) a
 * tela "Instalar o aplicativo" continua sendo o lugar que explica o porquê.
 */
export type ModoDoConvite = "pedido" | "passos" | null;

export function modoDoConvite(estado: EstadoDoApp | null, instaladoAgora: boolean): ModoDoConvite {
  if (instaladoAgora) return null;
  switch (estado) {
    case "android-botao":
      return "pedido";
    case "iphone":
    case "iphone-outro-navegador":
      return "passos";
    default:
      return null;
  }
}

/** O convite do menu. Sem aparelho lido (servidor, primeira renderização), não há convite. */
export function useConviteDeInstalacao(): ModoDoConvite {
  const temPedido = usePedidoDeInstalacao();
  const [aparelho, setAparelho] = useState<Aparelho | null>(null);
  const [instaladoAgora, setInstaladoAgora] = useState(false);

  useEffect(() => {
    let vivo = true;
    // Aparelho ilegível (sem matchMedia, por exemplo) = sem convite, nunca erro no menu.
    void lerAparelho()
      .then((lido) => {
        if (vivo) setAparelho(lido);
      })
      .catch(() => undefined);
    // Instalou por aqui ou pelo menu do navegador: o item some na hora.
    const aoInstalar = () => setInstaladoAgora(true);
    window.addEventListener("appinstalled", aoInstalar);
    return () => {
      vivo = false;
      window.removeEventListener("appinstalled", aoInstalar);
    };
  }, []);

  return modoDoConvite(aparelho ? estadoDoApp({ ...aparelho, temPedido }) : null, instaladoAgora);
}
