"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { parametrosDaJanela, type JanelaDeMetricas } from "@/lib/metrics/periodo-do-desempenho";
import type { ConversaoPorAnuncio } from "@/lib/metrics/conversao-por-anuncio";
import type { ContatosNovos } from "@/lib/metrics/contatos-novos";

/** O corpo de `GET /api/v1/metrics/contatos-novos` (#5627, conversão na #6316). */
export interface ContatosNovosDoPeriodo extends ContatosNovos {
  window: { from: string; to: string };
  /** Opcional para leitura antiga em cache; a rota atual sempre devolve. */
  conversao?: ConversaoPorAnuncio;
}

/**
 * Cartão "Contatos novos". Mesma janela dos outros painéis do Desempenho: sem
 * `from`/`to` a rota corta 30 dias, e o período escolhido na tela é o mesmo que
 * chega aqui. A RLS escopa o que cada papel enxerga — a tela não filtra.
 */
export function useContatosNovos(janela: JanelaDeMetricas) {
  const busca = parametrosDaJanela(janela);
  return useQuery({
    queryKey: ["metrics", "contatos-novos", janela],
    queryFn: async () =>
      apiClient.get<{ data: ContatosNovosDoPeriodo }>(
        `/api/v1/metrics/contatos-novos${busca.size ? `?${busca}` : ""}`,
      ),
    staleTime: 30_000,
    enabled: janela !== undefined,
  });
}
