/**
 * O QUE ACONTECE DEPOIS DE UMA OCORRÊNCIA da série (segunda parte da #3118).
 *
 * Regra de negócio, em um lugar só:
 *   - encaminhada, falhou ou pulada (número fora do ar + `cancelar`): a série segue
 *     para a PRÓXIMA ocorrência, a partir de agora. Sem rajada: as ocorrências que
 *     passaram enquanto o cron esteve parado não são disparadas de uma vez.
 *   - quem agendou perdeu o acesso à empresa: a série inteira para (`sem_acesso`).
 *   - não há próxima ocorrência (passou do término, ou a série era única): a série
 *     termina com o desfecho dela.
 *
 * Função pura: o cron só grava o que ela devolve.
 */
import { offsetEmMinutos } from "@/lib/agenda/fuso";
import { proximaOcorrenciaDepois, type RegraDeRecorrencia } from "@/lib/agendamento-mensagem/recorrencia";

export type DesfechoDaOcorrencia = {
  status: "encaminhada" | "falhou" | "cancelada";
  motivo: string | null;
  scheduled_at?: string;
};

/** Próximo `scheduled_at` ISO da série, ou `null` quando ela termina neste desfecho. */
export function proximoDaSerie(regra: RegraDeRecorrencia, agora: Date, desfecho: DesfechoDaOcorrencia): string | null {
  if (desfecho.status === "cancelada" && desfecho.motivo === "sem_acesso") return null;
  const proxima = proximaOcorrenciaDepois(regra, agora);
  if (!proxima) return null;

  if (desfecho.scheduled_at) {
    // A skipped local time used to be stored one clock jump too early. If the
    // corrected instant is that same occurrence, advance past it. Compare the
    // stored schedule, since a delayed worker may be processing an earlier day.
    const scheduled = new Date(desfecho.scheduled_at);
    const jump = offsetEmMinutos(proxima, regra.tz) - offsetEmMinutos(scheduled, regra.tz);
    if (jump > 0 && proxima.getTime() - scheduled.getTime() === jump * 60_000) {
      return proximaOcorrenciaDepois(regra, proxima)?.toISOString() ?? null;
    }
  }
  return proxima.toISOString();
}
