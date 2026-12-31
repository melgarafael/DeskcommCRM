"use client";

import { useQuery } from "@tanstack/react-query";

import { useConsultaDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { apiClient } from "@/lib/api/client";
import { TAREFA_ENCERRADA } from "@/lib/trabalhadores/contratos";
import type { TarefaDoAssistente, Unico } from "@/lib/trabalhadores/respostas";

import { CHAVE, RAIZ } from "./raiz";

/** As tarefas passadas para a equipe numa conversa com o Assistente. Fora de `consultas.ts` porque a janela dele está na casca do app. */
export function useTarefasDoAssistente(conversa: string) {
  return useConsultaDepoisDeMontar(
    useQuery({
      queryKey: [CHAVE, "assistente", conversa],
      queryFn: async () => (await apiClient.get<Unico<TarefaDoAssistente[]>>(`${RAIZ}/assistente/${conversa}`)).data,
      refetchInterval: (q) => (q.state.data?.some((x) => !TAREFA_ENCERRADA.includes(x.situacao)) ? 15_000 : false),
    }),
    true,
  );
}
