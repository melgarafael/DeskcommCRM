import type { Pool } from "pg";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { cancelJob, failJob, type JobRow } from "@/lib/agent-engine/queue/queue";
import { registrarRetornoNaoEnviado } from "@/lib/agent-engine/agent/human-cases";
import { descartarFollowupObsoleto } from "@/lib/atendimento/descartar-followup-obsoleto";
import { descartarRespostaDeCasoObsoleta } from "@/lib/atendimento/descartar-resposta-de-caso";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";

/** Disposição usada pelo catch real do worker, sem iniciar seus loops no teste.
 * O lease original protege toda escrita; nunca cancela o trabalho de outro ciclo.
 */
export async function disporJobAposFalha(
  pool: Pool,
  job: JobRow,
  workerId: string,
  error: unknown,
  terminal: boolean,
  log: Pick<Logger, "warn">,
): Promise<void> {
  if (
    error instanceof StaleServiceBoundaryError &&
    job.kind === "case_reply_turn" &&
    typeof job.payload.case_id === "string"
  ) {
    await descartarRespostaDeCasoObsoleta(pool, job, workerId, log);
    await registrarRetornoNaoEnviado(
      pool,
      job.organization_id,
      job.payload.case_id,
      "o atendimento mudou antes do envio (fronteira do atendimento vencida)",
    );
    // O descarte acima já encerrou o job (ou o lease mudou e o próximo ciclo
    // decide). Cair no `else` daqui chamaria `cancelJob` uma segunda vez com o
    // lease já consumido — ruído que sugere outra decisão sobre o mesmo job.
    return;
  }
  if (error instanceof StaleServiceBoundaryError && job.kind === "followup_turn") {
    await descartarFollowupObsoleto(pool, job, workerId, log);
  } else {
    // Sem o carimbo do claim, cancelar ou falhar só conferiria `locked_by`, que é
    // um por processo: casaria com o claim novo de outra execução deste worker.
    // Mesma regra da entrega transacional no worker: nada é gravado e o reaper decide.
    const claim = claimOfJob(job);
    if (!claim) {
      log.warn("job sem carimbo do claim: nada gravado, o reaper decide", { job_id: job.id, kind: job.kind });
      return;
    }
    if (terminal) {
      const reason = error instanceof Error ? error.message : String(error);
      await cancelJob(pool, job.id, workerId, (reason.split("\n", 1)[0] ?? "").slice(0, 300), claim.acquired_at);
    } else {
      await failJob(pool, job.id, workerId, error, claim.acquired_at);
    }
  }
}
