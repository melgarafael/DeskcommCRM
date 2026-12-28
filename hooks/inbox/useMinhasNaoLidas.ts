"use client";

import { useQuery } from "@tanstack/react-query";

import { useIntervaloDasContagens, type FiltrosDaContagem } from "@/hooks/inbox/useConversationCounts";
import { useConsultaDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { apiClient } from "@/lib/api/client";
import { marcadoresEscolhidos } from "@/lib/inbox/marcador-da-conversa";

/**
 * Quantas conversas abertas DE QUEM ESTÁ LOGADO têm mensagem não lida — o número
 * amarelo do menu e da aba Minhas.
 *
 * A chave começa por `conversation-counts` de propósito: tudo o que invalida as
 * contagens (mensagem nova, conversa lida, troca de dono) atualiza este número.
 * Arquivo próprio porque é outra pergunta, e não um campo da contagem da Fila.
 */
export function useMinhasNaoLidas(
  orgId: string | null,
  filtros: FiltrosDaContagem = {},
  ligado = true,
) {
  const qs = new URLSearchParams();
  if (filtros.unread) qs.set("unread", "true");
  for (const marcador of marcadoresEscolhidos(
    typeof filtros.tag === "string" ? [filtros.tag] : (filtros.tag ?? []),
  ))
    qs.append("tag", marcador);
  if (filtros.tagMode === "ou") qs.set("modo", "ou");
  if (filtros.channel_session_id) qs.set("channel_session_id", filtros.channel_session_id);
  if (filtros.sector_id) qs.set("sector_id", filtros.sector_id);
  const sufixo = qs.toString();
  qs.set("somente", "nao_lidas");

  const habilitada = !!orgId && ligado;
  const intervalo = useIntervaloDasContagens();
  // A casca pede antes de a página hidratar (ver `useConsultaDepoisDeMontar`).
  return useConsultaDepoisDeMontar(useQuery({
    queryKey: ["conversation-counts", orgId, sufixo, "nao-lidas"],
    enabled: habilitada,
    refetchInterval: intervalo,
    refetchIntervalInBackground: false,
    queryFn: () =>
      apiClient
        .get<{ data: { minhas_nao_lidas: number } }>(`/api/v1/conversations/counts?${qs.toString()}`)
        .then((r) => r.data.minhas_nao_lidas),
  }), habilitada);
}
