import type { Pool } from "pg";

import { logger } from "@/lib/logger";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { fatosDaOrganizacao } from "@/lib/agent-engine/agent/fatos-da-organizacao";
import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { cancelJob, type JobRow } from "@/lib/agent-engine/queue/queue";
import { registrarRetornoDescartado } from "@/lib/atendimento/aviso-retorno-descartado";

/**
 * A RESPOSTA AO CASO QUE NÃO SAI — e o aviso que faltava (#5336).
 *
 * ═══ O DESFECHO ESTÁ CERTO; O SILÊNCIO NÃO ESTAVA ═══
 *
 * O `case_reply_turn` nasce de um humano respondendo na tela do caso. Quando a
 * demanda muda entre a escrita e o envio, `assertCurrentServiceBoundary` lança
 * `service_boundary_stale` e o turno NÃO pode sair: mandar o texto escreveria ao
 * cliente em nome de um atendimento que já não é aquele. A régua da fronteira
 * fica como está — esta função não a toca e não reenvia nada.
 *
 * O defeito era outro: quem escreveu via a tela aceitar o texto e a mensagem
 * sumia sem que nenhuma superfície contasse. O job ia para `failed`, e o aviso
 * da #4696 só existia no caminho do `followup_turn`. Aqui a resposta descartada
 * passa pelo MESMO gravador (`registrarRetornoDescartado`): a Central ganha o
 * aviso com destino clicável na conversa e a ficha do contato ganha a linha do
 * tempo. Canal reusado, nunca inventado.
 *
 * ═══ POR QUE ALGUMAS DECISÕES SÃO O QUE SÃO ═══
 *
 *   * a conversa vem do CASO (`agent_cases.conversation_id`), que é a fonte
 *     confiável de destino; a fronteira do job é só reserva. Sem conversa não
 *     há aviso com destino — e aviso sem destino é meio aviso. Nesse caso o log
 *     é a última testemunha, para o silêncio não voltar por outro caminho;
 *   * o descarte e o aviso são a MESMA transação, como no follow-up: o worker
 *     pode morrer entre duas escritas com a mesma facilidade com que morre
 *     antes de qualquer uma;
 *   * `cancelJob` devolve `null` quando o lease mudou entre o `for update` e o
 *     update: o descarte não é deste ciclo e o aviso também não. O job continua
 *     para quem o tem, e o dedup por conversa garante um único aviso quando
 *     ele for descartado de verdade;
 *   * `registrarRetornoDescartado` isola cada rastro em savepoint, então um
 *     aviso que estoure não desfaz o descarte — o desfecho técnico do job
 *     (`failed` com `service_boundary_stale`) não muda por causa do aviso.
 */
export async function descartarRespostaDeCasoObsoleta(
  pool: Pool,
  job: JobRow,
  workerId: string,
  log: Pick<Logger, "warn"> = logger,
): Promise<void> {
  const claim = claimOfJob(job);
  if (!claim || job.kind !== "case_reply_turn") return;
  const caseId = typeof job.payload?.case_id === "string" ? job.payload.case_id : null;
  // FORA da transação, como em `aviso-caso-obsoleto.ts`: uma leitura que falhe
  // lá dentro a deixaria abortada. `fatosDaOrganizacao` nunca lança — no pior
  // caso o aviso sai em português.
  const { idioma } = await fatosDaOrganizacao(pool, job.organization_id);

  const tx = await pool.connect();
  try {
    await tx.query("begin");
    const { rows } = await tx.query(
      `select id from job_queue where organization_id=$1 and id=$2
         and kind='case_reply_turn' and status='running' and locked_by=$3
         and locked_at=$4::timestamptz for update`,
      [job.organization_id, job.id, workerId, claim.acquired_at],
    );
    if (!rows.length) {
      // Não registra descarte nem altera o lease que já pertence a outro ciclo.
      log.warn("resposta_de_caso_stale_discard_lease_changed", {
        job_id: job.id,
        organization_id: job.organization_id,
        kind: job.kind,
      });
      await tx.query("commit");
      return;
    }

    // Lida DEPOIS do lock e ANTES do cancel: o destino do aviso não pode
    // depender de uma leitura que aconteça com o job já encerrado.
    const conversa =
      (await conversaDoCaso(tx, job.organization_id, caseId)) ?? conversaDaFronteira(job);
    const descartado = await cancelJob(tx, job.id, workerId, "service_boundary_stale", claim.acquired_at);

    if (descartado) {
      const contato = job.contact_id;
      if (conversa && contato) {
        const rastro = await registrarRetornoDescartado(
          tx,
          {
            organizationId: job.organization_id,
            contactId: contato,
            conversationId: conversa,
            jobId: job.id,
            // Resposta humana não tem horário combinado: a frase não inventa um.
            combinadoPara: null,
            origem: "resposta_humana",
            idioma,
          },
          log,
        );
        if (rastro.falhou) {
          // Uma das escritas ESTOUROU (savepoint desfeito): o descarte vale,
          // mas o rastro ficou pela metade ou some. O log é a última
          // testemunha. Aviso deduplicado e ficha sem negócio NÃO entram aqui.
          log.warn("resposta_de_caso_descartada_sem_rastro", {
            job_id: job.id,
            organization_id: job.organization_id,
            contact_id: contato,
          });
        }
      } else {
        // Sem conversa (ou sem contato) não há destino para o aviso. Não inventa
        // referência morta — mas também não cala: o log diz o que faltou.
        log.warn("resposta_de_caso_descartada_sem_conversa", {
          job_id: job.id,
          organization_id: job.organization_id,
          case_id: caseId,
          tem_conversa: Boolean(conversa),
          tem_contato: Boolean(contato),
        });
      }
    }
    await tx.query("commit");
  } catch (error) {
    await tx.query("rollback");
    throw error;
  } finally {
    tx.release();
  }
}

/** O destino do aviso: a conversa do caso, quando o caso ainda existe. */
async function conversaDoCaso(
  tx: Pick<Pool, "query">,
  organizationId: string,
  caseId: string | null,
): Promise<string | null> {
  if (!caseId) return null;
  const { rows } = await tx.query<{ conversation_id: string | null }>(
    `select conversation_id from agent_cases where organization_id=$1 and id=$2`,
    [organizationId, caseId],
  );
  const conversa = rows[0]?.conversation_id;
  return typeof conversa === "string" && conversa.length > 0 ? conversa : null;
}

/**
 * Reserva: a conversa gravada na fronteira do job.
 *
 * `service_boundary.conversation_id` é a identidade do atendimento na emissão do
 * turno — não o estado atual. Serve quando o caso já não está legível e ainda
 * assim há um fio para onde apontar o aviso.
 */
function conversaDaFronteira(job: JobRow): string | null {
  const fronteira = job.payload?.service_boundary as { conversation_id?: unknown } | null | undefined;
  const conversa = fronteira?.conversation_id;
  return typeof conversa === "string" && conversa.length > 0 ? conversa : null;
}
