"use client";
import { createContext, useContext } from "react";

/**
 * O contrato do chat flutuante, sem a janela.
 *
 * Mora à parte do `ChatFlutuante.tsx` de propósito: o card do funil só precisa
 * saber SE há janela por perto e como pedi-la. Importar o provider traria junto
 * o fio e o compositor do Inbox inteiros para todo lugar que desenha um card —
 * inclusive a ficha do contato, que nunca abre a janela.
 */
export interface ChatFlutuanteApi {
  /** Abre (ou traz para a frente) a conversa na janela. */
  abrir: (conversationId: string) => void;
  fechar: () => void;
  /** A conversa da janela agora, ou `null`. */
  conversaAberta: string | null;
}

export const ContextoDoChatFlutuante = createContext<ChatFlutuanteApi | null>(null);

/** `null` fora do funil: quem chama cai para o elo do Inbox. */
export function useChatFlutuante(): ChatFlutuanteApi | null {
  return useContext(ContextoDoChatFlutuante);
}
