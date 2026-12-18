"use client";

import { useEffect, useState } from "react";

import { lerAparelho, type Aparelho } from "./aparelho";
import { estadoDoApp, type EstadoDoApp } from "./estado-da-instalacao";
import { usePedidoDeInstalacao } from "./pedido-de-instalacao";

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

export function modoDoConvite(estado: EstadoDoApp | null): ModoDoConvite {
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

  useEffect(() => {
    let vivo = true;
    // Aparelho ilegível (sem matchMedia, por exemplo) = sem convite, nunca erro no menu.
    void lerAparelho()
      .then((lido) => {
        if (vivo) setAparelho(lido);
      })
      .catch(() => undefined);
    // Instalou por aqui ou pelo menu do navegador: `pedido-de-instalacao.ts` zera
    // o pedido no `appinstalled`, o estado deixa de ser `android-botao` e o item some.
    return () => {
      vivo = false;
    };
  }, []);

  return modoDoConvite(aparelho ? estadoDoApp({ ...aparelho, temPedido }) : null);
}
