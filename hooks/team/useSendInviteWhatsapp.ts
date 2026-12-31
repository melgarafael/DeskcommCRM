"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";

/**
 * O desfecho do envio do convite pelo WhatsApp (#5714).
 *
 * `mensagem` vem pronta da rota, no idioma de quem clicou: a mesma frase é usada
 * para "saiu" e para "não saiu porque a conexão está desconectada", e traduzi-la
 * de novo aqui seria a segunda redação do mesmo motivo.
 */
export interface ResultadoDoConviteNoWhatsapp {
  enviado: boolean;
  codigo?: string;
  mensagem: string;
  destinoMascarado?: string;
}

export interface EnvioDoConviteNoWhatsapp {
  id: string;
  channel_session_id: string;
  telefone: string;
}

export function useSendInviteWhatsapp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, channel_session_id, telefone }: EnvioDoConviteNoWhatsapp) =>
      apiClient.post<{ data: ResultadoDoConviteNoWhatsapp }>(
        `/api/v1/team/invites/${id}/whatsapp`,
        { channel_session_id, telefone },
      ),
    onError: showApiError,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["team"] });
    },
  });
}
