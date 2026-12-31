/**
 * Mantém o lease de um job vivo enquanto o handler roda (#5926).
 *
 * O lease da fila é `QUEUE_VISIBILITY_TIMEOUT_MS` (600 s por default) e vale para
 * TODO job — inclusive os que legitimamente demoram mais que isso (turno de
 * resposta com modelo lento, laço de ferramentas, espera de mídia). Sem batida, o
 * reaper considera o job órfão e o devolve para a fila com o handler ainda
 * rodando: duas execuções do mesmo turno, e o cliente recebe a bolha 1 de uma e a
 * bolha 2 da outra.
 *
 * O relógio do reaper não é "o handler terminou?" — é "o processo que claimou
 * ainda está vivo?". Quem responde isso é uma batida periódica: enquanto este
 * processo roda, `renovar` acha a linha; se ele morre, a batida para sozinha e o
 * lease vence no ritmo de antes (que é o comportamento desejado para worker
 * morto).
 *
 * ⚠️ A batida NÃO é `locked_at = now()`: `locked_at` é a marca da aquisição,
 * comparada por igualdade em `completeJob`/`failJob` e na cerca do turno
 * (`fronteira-server.ts:103`). `renovarLease` grava a renovação no `payload` e
 * deixa o `locked_at` em paz — ver o contrato em `queue.ts`.
 *
 * ─── A batida tem TETO ────────────────────────────────────────────────────────
 *
 * "Processo vivo" não é "turno andando": um handler travado (promessa que nunca
 * resolve) com o processo de pé renovaria para sempre — e o claim pula contato
 * que tem job `running` (`queue.ts`, `CLAIM_SQL`), então esse contato ficaria
 * calado até o worker reiniciar. Por isso a batida para depois de `tetoMs`
 * contados do início do handler; daí o lease vence no ritmo normal e o reaper
 * devolve o job. No padrão (lease 600 s, intervalo 200 s, teto 1800 s) a última
 * batida é aos 1600 s, o lease vence aos 2200 s e o reaper (1×/min) devolve o
 * job em cerca de 37 min.
 *
 * Falha da batida não derruba o turno: o pior caso é o de antes desta mudança
 * (lease vence e o reaper devolve), e uma exceção aqui não pode custar a resposta
 * que o cliente está esperando.
 */
import type { Logger } from '../obs/logger';

export interface DepsDoLeaseVivo {
  /** Uma batida: `true` = o job ainda é deste worker. Nunca deve lançar. */
  renovar: () => Promise<boolean>;
  /** Intervalo entre batidas — uma fração do lease (o worker usa `timeout / 3`). */
  intervaloMs: number;
  /**
   * Depois de quanto tempo do início do handler a batida para de renovar
   * (o worker usa `3 × timeout`). Ausente/0 = sem teto.
   */
  tetoMs?: number;
  /** Relógio em ms — injetável para teste. Padrão `Date.now`. */
  agora?: () => number;
  log: Logger;
  jobId?: string;
}

/**
 * Roda `executar` com a batida ligada e a desliga SEMPRE no fim (inclusive em
 * erro/throwing), para não deixar timer renovando lease de job já concluído.
 *
 * A batida não é reentrante: se uma delas ainda está em voo (banco lento), o
 * tique seguinte é ignorado em vez de empilhar UPDATEs.
 */
export async function comLeaseVivo<T>(
  deps: DepsDoLeaseVivo,
  executar: () => Promise<T>,
): Promise<T> {
  if (!(deps.intervaloMs > 0)) return executar();

  const agora = deps.agora ?? Date.now;
  const inicio = agora();
  let vivo = true;
  let emVoo = false;
  const timer = setInterval(() => {
    if (!vivo || emVoo) return;
    if (deps.tetoMs !== undefined && deps.tetoMs > 0 && agora() - inicio >= deps.tetoMs) {
      vivo = false;
      clearInterval(timer);
      deps.log.warn('turno passou do teto da batida — lease deixa de ser renovado', {
        ...(deps.jobId === undefined ? {} : { job_id: deps.jobId }),
        teto_ms: deps.tetoMs,
      });
      return;
    }
    emVoo = true;
    void deps
      .renovar()
      .then((renovou) => {
        if (renovou || !vivo) return;
        vivo = false;
        clearInterval(timer);
        deps.log.warn('lease do job perdido durante o turno — batida encerrada', {
          ...(deps.jobId === undefined ? {} : { job_id: deps.jobId }),
        });
      })
      .catch((err: unknown) => {
        // Falha de rede/banco não encerra a batida: a próxima tentativa pode
        // achar a linha. O que NÃO pode acontecer é derrubar o turno por isto.
        deps.log.warn('batida do lease falhou — turno segue', {
          ...(deps.jobId === undefined ? {} : { job_id: deps.jobId }),
          error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
        });
      })
      .finally(() => {
        emVoo = false;
      });
  }, deps.intervaloMs);
  // Não segura o processo aberto (shutdown do worker e testes): a batida existe
  // enquanto o handler existe, não além dele.
  timer.unref?.();

  try {
    return await executar();
  } finally {
    vivo = false;
    clearInterval(timer);
  }
}
