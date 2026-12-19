"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";

/**
 * MARCAR COMO LIDA / NÃO LIDA — só por GESTO, nunca por abrir.
 *
 * Até 18/12 a conversa aberta virava "lida" sozinha depois de 1,5s em foco
 * (EPIC-03 S-03.10). É o defeito do WhatsApp: a pessoa abre, se distrai, a
 * conversa perde o negrito e o lead some da Fila de não lidas. A regra agora:
 *
 *   • abrir NÃO marca como lida;
 *   • a RESPOSTA HUMANA marca (envio pela tela ou "em nome de" — ver
 *     `messages/_handler.ts`); a resposta da IA não marca;
 *   • o botão "Marcar como lida" / "Marcar como não lida" (cabeçalho e menu da
 *     linha) marca.
 *
 * As invalidações são as do antigo `useMarkAsRead` (#998): o contador do topo
 * vive na família `["conversation-counts", ...]`, que nem `["conversations"]`
 * nem `["conversation", id]` alcançam por prefixo.
 */
export function useMarcarLeitura() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, naoLida }: { id: string; naoLida: boolean }) =>
      apiClient.post<{ data: unknown }>(
        `/api/v1/conversations/${id}/${naoLida ? "mark-unread" : "mark-read"}`,
        {},
      ),
    onError: (err) => showApiError(err),
    onSuccess: (_data, { id }) => {
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["conversation", id] });
      qc.invalidateQueries({ queryKey: ["conversation-counts"] });
    },
  });
}
