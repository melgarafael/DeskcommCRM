"use client";
/**
 * Motivos de encerramento (migration 9591): a lista da organização, e o CRUD
 * de quem gerencia em Configurações › Atendimento.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import type { MotivoDeEncerramento } from "@/lib/atendimento/motivos-de-encerramento";

export const MOTIVOS_KEY = ["settings", "close-reasons"] as const;

/** `soAtivos`: o diálogo de encerrar só oferece os ativos. */
export function useMotivosDeEncerramento(opcoes: { soAtivos?: boolean; ligado?: boolean } = {}) {
  const soAtivos = opcoes.soAtivos === true;
  return useQuery({
    queryKey: [...MOTIVOS_KEY, soAtivos ? "ativos" : "todos"],
    enabled: opcoes.ligado ?? true,
    queryFn: async () =>
      apiClient.get<{ data: MotivoDeEncerramento[] }>(
        `/api/v1/settings/close-reasons${soAtivos ? "?ativos=1" : ""}`,
      ),
    staleTime: 60_000,
  });
}

export function useCriarMotivo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { name: string; sort_order?: number }) =>
      apiClient.post<{ data: MotivoDeEncerramento }>("/api/v1/settings/close-reasons", input),
    onError: (err) => showApiError(err),
    onSuccess: () => qc.invalidateQueries({ queryKey: MOTIVOS_KEY }),
  });
}

export function useAtualizarMotivo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      patch,
    }: {
      id: string;
      patch: Partial<Pick<MotivoDeEncerramento, "name" | "is_active" | "sort_order">>;
    }) => apiClient.patch<{ data: MotivoDeEncerramento }>(`/api/v1/settings/close-reasons/${id}`, patch),
    onError: (err) => showApiError(err),
    onSuccess: () => qc.invalidateQueries({ queryKey: MOTIVOS_KEY }),
  });
}

export function useApagarMotivo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      apiClient.delete<{ data: { id: string } }>(`/api/v1/settings/close-reasons/${id}`),
    onError: (err) => showApiError(err),
    onSuccess: () => qc.invalidateQueries({ queryKey: MOTIVOS_KEY }),
  });
}
