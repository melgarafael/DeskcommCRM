"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import type { ConversationWithContact } from "./useConversationsRealtime";

/**
 * Busca uma conversa por id (G4-02, GAP D). RLS-scoped: uma conversa fora do
 * escopo do agent (own*) volta 404 — o caller distingue "not found" de "carregando"
 * para renderizar um estado vazio claro em deep-link, sem stack trace. `retry:false`
 * evita re-tentar o 404.
 */
export async function lerConversa(id: string, signal: AbortSignal, orgId?: string) {
  const resposta = await apiClient.get<{ data: ConversationWithContact }>(`/api/v1/conversations/${id}`, {
    signal,
    headers: orgId ? { [HEADER_ORG_DA_ABA]: orgId } : undefined,
  });
  return resposta.data;
}

export function useConversation(id: string | null, enabled: boolean, orgId?: string) {
  return useQuery({
    queryKey: ["conversation", id],
    enabled: enabled && !!id,
    retry: false,
    queryFn: async ({ client, queryKey, signal }) => {
      try {
        return await lerConversa(id!, signal, orgId);
      } catch (erro) {
        // A recusa DESCARTA a leitura anterior, em vez de só escondê-la: o erro
        // guardado é sempre o último, e uma falha passageira depois da recusa a
        // traria de volta à tela.
        if (!signal.aborted && leituraRecusada(erro)) {
          client.getQueryCache().find({ queryKey, exact: true })?.setState({ data: undefined, dataUpdatedAt: 0 });
        }
        throw erro;
      }
    },
  });
}

/** true quando o erro é um 404 (conversa inexistente ou fora do escopo). */
export function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** true quando o servidor recusou a leitura (sessão, permissão ou escopo), e não quando ela só falhou. */
export function leituraRecusada(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}
