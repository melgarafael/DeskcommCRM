"use client";

/**
 * Os ATALHOS EXTERNOS NO MENU como a barra lateral os lê: por PROP do servidor,
 * como `useMarcaDaInstalacao` (`lib/branding/contexto.tsx`).
 *
 * `app/app/layout.tsx` lê `atalhosDoMenu()` UMA vez por render, dentro do mesmo
 * `Promise.all` das outras consultas, e entrega aqui. É proibido ler no cliente
 * ou chamar Server Action a partir da barra: o que o servidor desenhou e o que
 * o cliente hidrata são o mesmo objeto, por construção.
 *
 * Sem provedor, a lista é vazia — e a barra desenha o menu de sempre.
 */
import { createContext, useContext, type ReactNode } from "react";

import type { AtalhoDoMenu } from "@/lib/branding/atalhos-do-menu";

const AtalhosDoMenu = createContext<readonly AtalhoDoMenu[]>([]);

export function AtalhosDoMenuProvider({
  atalhos,
  children,
}: {
  atalhos: readonly AtalhoDoMenu[];
  children: ReactNode;
}) {
  return <AtalhosDoMenu.Provider value={atalhos}>{children}</AtalhosDoMenu.Provider>;
}

export function useAtalhosDoMenu(): readonly AtalhoDoMenu[] {
  return useContext(AtalhosDoMenu);
}
