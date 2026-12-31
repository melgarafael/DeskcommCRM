import type { Pool, PoolClient } from "pg";
import { logger } from "@/lib/logger";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { cancelJob, type JobRow } from "@/lib/agent-engine/queue/queue";
import { registrarRetornoDescartado } from "@/lib/atendimento/aviso-retorno-descartado";

/** Descartar o turno não cancela a inscrição: pause/cancel continuam sendo
 * decisões do fluxo. O rastro permite retomar sem falso worker morto.
 * Só o worker (sem auth.uid de uma sessão) chama esta função.
 *
 * ═══ O DESCAPE É CORRETO; O SILÊNCIO NÃO ERA (#4696) ═══
 *
 * Quando o atendimento muda antes do disparo (`service_boundary_stale` em
 * `assertCurrentServiceBoundary`), mandar a mensagem combinada seria escrever
 * ao cliente em nome de um atendimento que já não existe. A regra de fronteira
 * fica como está. O que faltava era CONTAR: até aqui o job ia para `failed` e
 * nada aparecia na Central nem na ficha do contato — 11 descartes em 17 dias no
 * relato, um deles com o cliente esperando um contato que nunca sairia.
 *
 * Por isso o descarte e o aviso são a MESMA transação: o aviso nasce no commit
 * que encerra o job, e não numa passada posterior que poderia não acontecer (o
 * worker morre entre as duas com a mesma facilidade com que morre antes de
 * qualquer uma). Cada rastro é isolado em savepoint DENTRO de
 * `registrarRetornoDescartado`: aviso que falha não pode derrubar o descarte.
 */
export async function descartarFollowupObsoleto(
  pool: Pool,
  job: JobRow,
  workerId: string,
  log: Pick<Logger, "warn"> = logger,
): Promise<void> {
  const claim = claimOfJob(job);
  if (!claim || job.kind !== "followup_turn") return;
  const contatoDoClaim = job.contact_id;
  const tx = await pool.connect();
  try {
    await tx.query("begin");
    await travarAContatoAntesDoJob(tx, job.organization_id, contatoDoClaim);
    const { rows } = await tx.query<{ id: string; contact_id: string | null }>(
      `select id, contact_id from job_queue where organization_id=$1 and id=$2
         and kind='followup_turn' and status='running' and locked_by=$3
         and locked_at=$4::timestamptz for update`,
      [job.organization_id, job.id, workerId, claim.acquired_at],
    );
    if (rows.length && contatoDoClaim && rows[0]?.contact_id !== contatoDoClaim) {
      // #6126 — a ficha deste job foi ABSORVIDA entre o claim e o mutex: quem
      // commitou foi uma fusão, e o mutex que esta transação segura é o da
      // ficha que saiu de cena. Escrever o rastro aqui seria escrever na
      // lápide (o aviso e a linha do tempo apontam para `contacts`), e pedir o
      // mutex da ficha que ficou DEPOIS de travar o job seria inverter de novo
      // a ordem que esta função acabou de acertar. Não é descarte deste ciclo:
      // o lease fica como está e o próximo claim — que relê `job_queue` — conta.
      log.warn("followup_stale_discard_ficha_mesclada", {
        job_id: job.id,
        organization_id: job.organization_id,
        contact_id: contatoDoClaim,
      });
    } else if (rows.length) {
      await tx.query(
        `select fn_followup_turno_descartado($1,$2) where public.fn_autonomous_turn_revoked($1,$2)`,
        [job.organization_id, job.id],
      );
      const descartado = await cancelJob(tx, job.id, workerId, "service_boundary_stale", claim.acquired_at);
      // O aviso nasce no MESMO commit do descarte. `cancelJob` devolve `null`
      // se o lease mudou entre o `for update` e o update — e aí o descarte não
      // é deste ciclo, então o aviso também não é (o próximo ciclo conta, e o
      // dedup por conversa garante um só).
      if (descartado) {
        const conversa = conversaDoJob(job);
        // O MESMO contato do mutex (e já conferido contra a linha do job): o
        // aviso e a linha do tempo escrevem na ficha que esta transação protege.
        const contato = contatoDoClaim;
        if (conversa && contato) {
          const rastro = await registrarRetornoDescartado(
            tx,
            {
              organizationId: job.organization_id,
              contactId: contato,
              conversationId: conversa,
              jobId: job.id,
              combinadoPara: job.run_after ?? null,
            },
            log,
          );
          if (rastro.falhou) {
            // Uma das escritas ESTOUROU (`falhou` é `!aviso.ok || !linha.ok`):
            // o descarte vale, mas o rastro ficou pela metade ou some. O log é a última testemunha — por isso é `warn` e
            // nomeia o job. Aviso deduplicado e ficha sem negócio aberto NÃO
            // entram aqui: são o desfecho normal, não falha.
            log.warn("followup_descartado_sem_rastro", {
              job_id: job.id,
              organization_id: job.organization_id,
              contact_id: job.contact_id,
            });
          }
        }
      }
    } else {
      // Não registra descarte nem altera o lease que já pertence a outro ciclo.
      log.warn("followup_stale_discard_lease_changed", {
        job_id: job.id, organization_id: job.organization_id, kind: job.kind,
      });
    }
    await tx.query("commit");
  } catch (error) {
    await tx.query("rollback");
    throw error;
  } finally {
    tx.release();
  }
}

/**
 * O MUTEX DA FICHA VEM ANTES DE QUALQUER LINHA (#6126).
 *
 * ═══ Qual é a ordem canônica, e por que é esta ═══
 *
 * CONTATO (mutex) → CONTATO (linha) → CONVERSA (linha) → JOB. É a ordem de
 * `fn_mesclar_contatos` (`supabase/baseline.sql`, "Mesmo mutex dos atendimentos,
 * ANTES de qualquer row lock") e a de `fn_followup_apply_step` (migration 9693,
 * #6025): `fn_service_lock(organização, contato)` é um advisory POR FICHA, e é
 * ele — não o `for update` — que serializa duas transações que vão mexer na
 * mesma ficha. Quem está com o mutex está com a ficha inteira; o outro espera
 * antes de pegar a primeira linha.
 *
 * ═══ O ciclo que faltava fechar aqui ═══
 *
 * O descarte travava o job primeiro e só depois pedia o contato, porque é a
 * linha do tempo (FK para `contacts`) que fecha a transação. A fusão faz o
 * contrário: segura os CONTATOS e, no repontamento das FKs, pede
 * `job_queue.contact_id`. Sobre a mesma ficha, as duas fecham o ciclo AB-BA:
 *
 *   · o descarte segura o JOB e pede o CONTATO (o `insert` da linha do tempo);
 *   · a fusão segura o CONTATO e pede o JOB (o `update job_queue set contact_id`).
 *
 * O Postgres escolhe a vítima: derrubada, a fusão é desfeita inteira e quem
 * clicou repete; derrubado o descarte, ele commita sem aviso e sem linha do
 * tempo — as duas escritas do rastro rodam em savepoint que engole o erro
 * (`aviso-retorno-descartado.ts`), e sobra só o `warn`. Com o mutex na frente
 * do `for update`, as duas transações não se cruzam mais: uma espera a outra no
 * advisory, sem linha nenhuma na mão.
 *
 * A releitura do `contact_id` sob o `for update` é o outro lado da #6025: o
 * contato vem do claim, então uma fusão que commitou ANTES daqui deixa este
 * mutex na ficha absorvida. Quem chama compara e trata a divergência.
 */
async function travarAContatoAntesDoJob(
  tx: PoolClient,
  organizacao: string,
  contato: string | null,
): Promise<void> {
  if (!contato) return;
  await tx.query("select public.fn_service_lock($1::uuid,$2::uuid)", [organizacao, contato]);
}

/**
 * A conversa do atendimento, da fronteira que o job carrega.
 *
 * `service_boundary.conversation_id` é gravado na emissão do turno (é a
 * identidade do atendimento, não o estado atual — a razão de existir da
 * `fronteira.ts`). Sem ele não há aviso com destino clicável, e aviso sem
 * destino é meio aviso: a pessoa lê que uma mensagem não sai e não tem para
 * onde ir.
 */
function conversaDoJob(job: JobRow): string | null {
  const fronteira = job.payload?.service_boundary as { conversation_id?: unknown } | null | undefined;
  const conversa = fronteira?.conversation_id;
  return typeof conversa === "string" && conversa.length > 0 ? conversa : null;
}
