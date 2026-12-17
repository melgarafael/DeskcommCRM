"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { Note } from "@/lib/types/messaging";

/** O trio que a rota de upload devolveu — é o corpo da nota, não uma mensagem. */
export interface AnexoDeNota {
  storage_path: string;
  media_mime: string;
  media_size_bytes: number;
}

interface CreateNoteArgs {
  conversation_id: string;
  body: string;
  /** Presente quando a nota nasceu com anexo (imagem colada, arquivo escolhido). */
  anexo?: AnexoDeNota;
}

export function useCreateNote() {
  const qc = useQueryClient();

  const nota = useMutation({
    mutationFn: async ({ conversation_id, body, anexo }: CreateNoteArgs) =>
      apiClient.post<{ data: Note }>(`/api/v1/conversations/${conversation_id}/notes`, {
        body,
        ...(anexo ? { anexo } : {}),
      }),
    onSuccess: (_res, args) => {
      qc.invalidateQueries({ queryKey: ["notes", args.conversation_id] });
    },
    onError: showApiError,
  });
  /**
   * #6262 — os callbacks passados ao `mutate` pertencem ao OBSERVER, e o
   * TanStack Query v5 só executa os da ÚLTIMA chamada quando dois envios se
   * sobrepõem. Aqui cada chamada tem o seu `mutateAsync` e dispara os próprios
   * `onSuccess`/`onError`/`onSettled`: o que falhou continua restaurável mesmo
   * depois de outro envio ter saído. Os callbacks do hook (`onSuccess`,
   * `onError`) continuam no `useMutation` e rodam para toda mutação.
   */
  return {
    ...nota,
    mutate: (
      entrada: CreateNoteArgs,
      opcoes?: Parameters<typeof nota.mutate>[1],
    ) => {
      const contexto = { client: qc, meta: undefined };
      void nota.mutateAsync(entrada).then(
        (dados) => {
          opcoes?.onSuccess?.(dados, entrada, undefined, contexto);
          opcoes?.onSettled?.(dados, null, entrada, undefined, contexto);
        },
        (erro) => {
          opcoes?.onError?.(erro, entrada, undefined, contexto);
          opcoes?.onSettled?.(undefined, erro, entrada, undefined, contexto);
        },
      );
    },
  };
}
