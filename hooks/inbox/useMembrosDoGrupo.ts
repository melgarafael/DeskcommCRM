"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { MembroDoGrupoNaTela } from "@/lib/grupos/mencao-no-compositor";

/**
 * Os participantes do grupo para o `@` da resposta (#5879).
 *
 * Só busca com o menu aberto (`enabled`), como a lista de atendentes da nota:
 * quem nunca digita `@` não custa uma ida ao WhatsApp. Um minuto de cache
 * basta — a lista muda quando alguém entra ou sai do grupo, e a próxima
 * abertura depois disso já vem nova.
 *
 * Falha não vira toast: sem lista, o menu diz que não achou ninguém e a
 * mensagem continua saindo como texto. A menção é enfeite, nunca bloqueio.
 */
export function useMembrosDoGrupo(conversationId: string, enabled: boolean) {
  return useQuery({
    // Fora do prefixo ["conversations"]: debaixo dele só moram as LISTAS
    // paginadas, e o realtime (`atualizacao-da-lista.ts`) e a recarga
    // (`recargaDasConversas.ts`) varrem o prefixo lendo `.pages`. Um array aqui
    // derrubava a mesclagem a cada UPDATE de conversa, e todo envio refazia a
    // ida ao WhatsApp pela invalidação do prefixo.
    queryKey: ["group-members", conversationId],
    queryFn: async () =>
      (await apiClient.get<{ data: MembroDoGrupoNaTela[] }>(`/api/v1/conversations/${conversationId}/group-members`))
        .data,
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}
