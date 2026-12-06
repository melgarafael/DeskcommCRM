"use client";
/**
 * AS CORES DOS NÚMEROS DA ORGANIZAÇÃO (issue #5469).
 *
 * ─── Um provider, e não um hook em cada componente ─────────────────────────
 *
 * A regra de cor depende da LISTA de números da organização (é ela que desempata
 * dois ids no mesmo tom, ver `lib/channels/cor-do-canal.ts`). Se cada rótulo
 * chamasse `useChannelSessions`, a lista seria lida de novo em cada linha, e os
 * componentes que hoje são puros — a linha da Inbox, o cabeçalho, o slot do card
 * do funil — passariam a exigir `QueryClientProvider` em todo teste que os monta.
 *
 * Aqui a leitura acontece UMA vez, no topo da tela que mostra números (Inbox e
 * quadro do funil), e desce por contexto. Sem provider — num teste, num trecho
 * isolado — o valor é `null` e o rótulo fica exatamente como era: cinza. Nada
 * quebra, nada pisca.
 */
import { createContext, useContext, useMemo, type ReactNode } from "react";

import { coresDosCanais } from "@/lib/channels/cor-do-canal";
import { useChannelSessions, type ChannelSession } from "@/hooks/channels/useChannelSessions";

export interface CoresDosCanais {
  cores: Record<string, string>;
  canais: ChannelSession[];
}

const Contexto = createContext<CoresDosCanais | null>(null);

export function CoresDosCanaisProvider({ children }: { children: ReactNode }) {
  const { data } = useChannelSessions();
  const valor = useMemo<CoresDosCanais | null>(() => {
    // Sem lista não há mapa: o certo é não pintar (e não um palpite por id, que
    // trocaria de cor quando a lista chegasse).
    if (!data) return null;
    // A cor ESCOLHIDA na tela de Conexões vem por `label_color`; o número que
    // não tem escolha continua com a cor derivada do id (#5500). A regra de
    // precedência mora em `coresDosCanais`, junto do desempate de colisão.
    const escolhidas: Record<string, string | null> = {};
    for (const canal of data) escolhidas[canal.id] = canal.label_color ?? null;
    return { cores: coresDosCanais(data.map((c) => c.id), escolhidas), canais: data };
  }, [data]);
  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

/** `null` = ainda não há lista (ou não há provider nesta árvore). */
export function useCoresDosCanais(): CoresDosCanais | null {
  return useContext(Contexto);
}
