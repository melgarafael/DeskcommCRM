"use client";
import { useQuery } from "@tanstack/react-query";

import { type ChannelSession, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { apiClient } from "@/lib/api/client";
import { canalDesativado } from "@/lib/channels/desativado";

/**
 * Os canais pausados que escondem conversa DESTA pessoa (#6216).
 *
 * Os pausados saem da lista de canais que o Inbox já carrega (e que não traz
 * canal arquivado). Só quando há algum a segunda pergunta sai: sem canal
 * pausado, que é o caso comum, o custo é zero. Falha de leitura não vira erro
 * de tela, o aviso apenas não aparece.
 */
export function useCanaisPausadosQueEscondem(orgId: string | null): ChannelSession[] {
  const pausados = (useChannelSessions().data ?? []).filter((c) => canalDesativado(c.metadata));
  const ids = pausados.map((c) => c.id).sort();
  const { data } = useQuery({
    // Os ids entram na chave: pausar ou retomar um canal refaz a pergunta.
    queryKey: ["conversas-ocultas-por-pausa", orgId, ids],
    queryFn: async () =>
      (await apiClient.get<{ data: { canais: string[] } }>("/api/v1/conversations/ocultas-por-pausa"))
        .data.canais,
    enabled: orgId !== null && ids.length > 0,
    staleTime: 60_000,
    // Canal pausado continua recebendo: a primeira conversa pode chegar depois.
    refetchInterval: 300_000,
    retry: false,
  });
  return pausados.filter((c) => data?.includes(c.id));
}
