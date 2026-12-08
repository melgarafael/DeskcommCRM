/**
 * useImportWhatsAppLabels — POST /api/v1/contacts/import/etiquetas-do-whatsapp.
 *
 * A importação é UMA passada (saída 3 da #5296): lê as etiquetas do WhatsApp
 * Business pela conexão pareada e soma aos contatos que já existem. Não há
 * cursor nem repetição automática — rodar de novo é seguro e não duplica
 * etiqueta, mas o gesto é do operador, não de um laço.
 *
 * Fetch cru pelo mesmo motivo de `useSyncPhoneContacts`: o corpo é JSON e o erro
 * precisa chegar como `ApiError` para o diálogo mostrar `message` na tela.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/types";
import type { ApiErrorBody } from "@/lib/api/types";
import { randomId } from "@/lib/random-id";

export interface ResumoDeEtiquetasDoWhatsapp {
  /** Etiquetas que o aplicativo devolveu, listas embutidas inclusas. */
  etiquetas_lidas: number;
  /** Quantas são etiqueta de negócio e foram lidas conversa a conversa. */
  etiquetas_importadas: number;
  /** Conversas 1:1 devolvidas pelas etiquetas importadas. */
  conversas_lidas: number;
  contatos_com_etiqueta: number;
  etiquetas_acrescentadas: number;
  /** Conversas 1:1 sem contato no CRM — não viram ficha nesta passada. */
  sem_contato: number;
}

export function useImportWhatsAppLabels() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (channelSessionId: string): Promise<ResumoDeEtiquetasDoWhatsapp> => {
      const res = await fetch("/api/v1/contacts/import/etiquetas-do-whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": randomId() },
        body: JSON.stringify({ channel_session_id: channelSessionId }),
        credentials: "same-origin",
      });
      const text = await res.text();
      const parsed = text ? (JSON.parse(text) as unknown) : null;
      if (!res.ok) {
        const e = (parsed as ApiErrorBody | null)?.error;
        throw new ApiError(
          res.status,
          e?.code ?? "unknown_error",
          e?.details,
          e?.request_id ?? randomId(),
          e?.message,
        );
      }
      return (parsed as { data: ResumoDeEtiquetasDoWhatsapp }).data;
    },
    onSuccess: () => {
      // Etiqueta mudou em contatos de qualquer página/filtro — invalida a
      // lista inteira (a chave dos duplicados é filha desta).
      void qc.invalidateQueries({ queryKey: ["contacts"] });
    },
  });
}
