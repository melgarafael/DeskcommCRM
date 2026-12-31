"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { AvaliacaoDoRitmo } from "@/lib/messaging/ritmo-de-conversas-novas";

/** A chave da recarga — o envio invalida esta, e a faixa recontagem sozinha. */
export const CHAVE_DO_RITMO_DE_CONVERSAS_NOVAS = "ritmo-de-conversas-novas";

interface RespostaDoRitmo {
  data: { ritmo: AvaliacaoDoRitmo | null };
}

/**
 * O ritmo de conversas novas da conexão que fala nesta conversa (#5893).
 *
 * `ritmo: null` é resposta legítima (canal sem risco de ban): a faixa não
 * aparece. Falha de rede também não derruba nada — `retry: false` e a faixa
 * simplesmente não existe, porque um aviso não pode virar erro de tela.
 */
export function useRitmoDeConversasNovas(conversationId: string) {
  return useQuery({
    queryKey: [CHAVE_DO_RITMO_DE_CONVERSAS_NOVAS, conversationId],
    queryFn: async () =>
      (await apiClient.get<RespostaDoRitmo>(`/api/v1/conversations/${conversationId}/ritmo-de-conversas-novas`))
        .data.ritmo,
    // Curto de propósito: a contagem anda com o expediente, e é o envio que
    // invalida. Um minuto evita uma leitura por re-render do inbox.
    staleTime: 60_000,
    retry: false,
  });
}
