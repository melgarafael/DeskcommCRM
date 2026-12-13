"use client";

import { useQuery } from "@tanstack/react-query";

import type { BloqueioDaGrade } from "@/lib/agenda/bloqueios-na-grade";
import { apiClient } from "@/lib/api/client";

/**
 * O que trava um serviço sem travar a pessoa — bloqueio de serviço, bloqueio de
 * recurso (aparelho locado) e o ocupado das "Agendas que bloqueiam este serviço".
 *
 * A pergunta é UMA, e quem responde é o banco (`fn_agenda_bloqueios_do_servico`,
 * migration 5852) — a MESMA régua que o motor de disponibilidade usa. A tela não
 * recalcula: se o motor mudar o que ocupa, esta consulta muda junto.
 *
 * O recorte é o MESMO que a grade já busca para os compromissos (`de`/`ate` em
 * instantes), sem a margem de um dia das exceções — bloqueio e evento externo
 * são instantes, não minuto de parede no fuso da jornada de alguém.
 *
 * A chave começa por `["agenda"]` de propósito: fechar ou abrir um serviço
 * invalida esse prefixo, e a grade repinta sem recarregar a página.
 *
 * Falha aqui NÃO vira aviso na tela: a faixa é leitura acessória, e a oferta de
 * horários (o que decide a marcação) não depende dela — quem recusa é a rota de
 * horários livres, que pergunta ao motor por conta própria.
 */
export function useBloqueiosDaGrade(recorte: { de: string; ate: string }) {
  return useQuery({
    queryKey: ["agenda", "servicos", "bloqueios", recorte.de, recorte.ate],
    queryFn: async (): Promise<BloqueioDaGrade[]> => {
      const qs = new URLSearchParams({ de: recorte.de, ate: recorte.ate });
      const r = await apiClient.get<{ data: BloqueioDaGrade[] }>(
        `/api/v1/agenda/servicos/bloqueios?${qs.toString()}`,
      );
      // A rota devolve `{ data }` (`ok()`), mas o `apiClient` já desembrulha em
      // algumas chamadas — aceitar as duas formas evita depender de qual delas
      // venceu no dia (a mesma defesa de `useFechamentosDaGrade`).
      return (
        (r as unknown as { data?: BloqueioDaGrade[] }).data ??
        (r as unknown as BloqueioDaGrade[]) ??
        []
      );
    },
  });
}
