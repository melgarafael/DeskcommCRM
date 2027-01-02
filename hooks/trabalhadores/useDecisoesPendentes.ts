"use client";

import { useQuery } from "@tanstack/react-query";

import { useConsultaDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { apiClient } from "@/lib/api/client";
import type { Unico } from "@/lib/trabalhadores/respostas";

import { CHAVE, RAIZ } from "./raiz";

/** O número ao lado do item do menu. Fica fora de `consultas.ts` porque a casca do app o carrega em toda tela. */
export function useDecisoesPendentes() {
  return useConsultaDepoisDeMontar(
    useQuery({
      queryKey: [CHAVE, "decisoes-do-menu"],
      queryFn: () => apiClient.get<Unico<{ total: number }>>(`${RAIZ}/tarefas/contagem`),
      refetchInterval: 60_000,
    }),
    true,
  );
}
