"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { RespostaDoAviso } from "@/lib/system/agendamento-contrato";

/** A chave do aviso; o painel do admin a invalida ao agendar, trocar ou cancelar. */
export const CHAVE_DO_AVISO_DE_ATUALIZACAO = ["system-update-notice"] as const;

/**
 * O aviso público da atualização agendada (`GET /api/v1/system/update/notice`).
 *
 * Qualquer usuário logado pergunta. O servidor guarda a resposta por 30 s, então
 * perguntar mais rápido não traria nada novo; o poll de 60 s faz um cancelamento
 * chegar a quem está com a tela aberta em cerca de um minuto. Falha de rede ou
 * 401 não quebra a tela: sem resposta, sem aviso (o mesmo padrão do saldo da IA).
 */
export function useAtualizacaoAgendada() {
  return useQuery({
    queryKey: CHAVE_DO_AVISO_DE_ATUALIZACAO,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
    queryFn: async () =>
      (await apiClient.get<{ data: RespostaDoAviso }>("/api/v1/system/update/notice")).data,
  });
}
