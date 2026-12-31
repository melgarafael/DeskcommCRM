/**
 * Recorte 4 do #636 — o que o turno REAL deixa gravado depois que o modelo fecha.
 *
 * Saiu de `inbound-turn.ts` sem mudar o que faz: mesmas escritas, mesma ordem,
 * mesmas mensagens de log. O que o turno entrega são VALORES, copiados na hora da
 * chamada; este módulo não lê nem escreve o estado do turno.
 *
 * A ordem é contrato, e por isso as cinco etapas são chamadas daqui e não do turno:
 * o checkpoint anterior é lido antes de o novo existir (a timeline recebe a
 * diferença), e o Operador e a nota leem o checkpoint que acabou de ser gravado.
 *
 * Só o checkpoint pode derrubar o turno. Os outros quatro são derivados: o cliente
 * já foi respondido, e cada um registra a própria falha e segue.
 *
 * Não roda em prévia: ela retorna antes, no turno.
 */
import type pg from 'pg';

import { resolveActiveLeadForContact, type LeadCandidate } from '@/lib/leads/active-lead';
import { emitAgentActivityForContact } from '@/lib/leads/agent-activity';
import { diffCheckpoint } from '@/lib/leads/checkpoint-diff';
import { recalculaScoreDoLead } from '@/lib/leads/score-writer';

import { insertInboxItem } from '../../db/repository';
import type { Logger } from '../../obs/logger';
import { enqueueJob, type JobRow } from '../../queue/queue';
import {
  insertCheckpoint,
  latestCheckpoint,
  type CheckpointContent,
  type LeadCheckpointRow,
} from '../abertura/checkpoint';
import type { PublishedAgentConfig } from '../agent-config';
import { promessasEmAberto } from '../declaracao';
import type { Idioma } from '../idioma-do-turno';
import type { LeadStage } from '../lead-state';
import { recordStageDivergenceCandidate } from '../stage-classifier';

/**
 * A decisão de ENFILEIRAR o Operador — irmã de `decidirSeRoda`, que decide se ele
 * RODA.
 *
 * A segunda era função pura desde o primeiro dia; a primeira ficou implícita em
 * "sempre". A decisão (e) da spec declarou o custo em dinheiro (+1 chamada com o
 * papel ligado) e ninguém declarou o custo em CAPACIDADE DE FILA, pago mesmo com o
 * papel desligado — o default de toda instalação.
 *
 * Por turno, para escrever uma linha de log num contêiner que o dono do negócio
 * nunca abre: um job, um slot de `QUEUE_MAX_CONCURRENCY` e a única vaga daquele
 * lead no lote do claim (`distinct on (coalesce(contact_id, id))`). Sob rajada, é o
 * turno de CRM sendo servido antes da próxima mensagem do cliente.
 *
 * O que se perde: o registro "papel_desligado" do handler. Aceitável — era um
 * `log.info` de worker, que `inbound-turn.ts` classifica como não-superfície, e a linha
 * do chamador o repõe no mesmo nível com custo zero de fila.
 *
 * O que isto NÃO conserta, e um leitor futuro vai supor que sim: com o papel
 * desligado, promessa feita pelo Conversador continua sem registro na Central. Era
 * assim antes e continua sendo.
 */
export function decidirSeEnfileiraOperador(input: {
  temAgentePublicado: boolean;
  papelLigado: boolean;
}): { enfileira: boolean; porque: 'ligado' | 'sem_agente' | 'papel_desligado' } {
  if (!input.temAgentePublicado) return { enfileira: false, porque: 'sem_agente' };
  if (!input.papelLigado) return { enfileira: false, porque: 'papel_desligado' };
  return { enfileira: true, porque: 'ligado' };
}

export interface FimDoTurno {
  pool: pg.Pool;
  runLog: Logger;
  tenantId: string;
  leadId: string;
  conversationId: string;
  job: JobRow;
  agentConfig: PublishedAgentConfig | null;
  idiomaDaOrg: Idioma;
  /** O checkpoint que o modelo fechou, já validado. */
  content: CheckpointContent;
  /** A chamada de modelo que produziu o checkpoint: é o lastro da linha na timeline. */
  closing: { callId?: string | null };
  /** A dica do classificador e o que o modelo confirmou por `update_lead_state`. */
  stageSuggestion: LeadStage | null;
  confirmedStage: LeadStage | null;
  goldenCandidates: boolean;
}

export async function gravarEfeitosDoFimDoTurno(fim: FimDoTurno): Promise<void> {
  const { pool, tenantId, leadId, job, content } = fim;
  // Wave 3 (2.4): o checkpoint anterior é lido ANTES de gravar o novo — a
  // timeline recebe o DIFF, nunca o snapshot. Emitir a cada turno encheria a
  // tela com "a IA pensou" e enterraria a única linha que muda o que alguém
  // faria a seguir.
  const checkpointAnterior = await latestCheckpoint(pool, tenantId, leadId);
  await insertCheckpoint(pool, { tenantId, leadId, jobId: job.id, content });

  await enfileirarOperadorDoTurno(fim);
  await registrarNaTimeline(fim, checkpointAnterior);
  await recalcularNotaDoNegocio(fim);
  await registrarDivergenciaDeEstagio(fim);
}

async function enfileirarOperadorDoTurno(fim: FimDoTurno): Promise<void> {
  const { pool, runLog, tenantId, leadId, conversationId, job, agentConfig, content } = fim;
  // ── O TURNO DO OPERADOR (spec 16 §3.2) ─────────────────────────────────────
  //
  // Enfileirado AQUI, pelo RUNTIME, logo depois de o checkpoint existir — nunca
  // por decisão do modelo. Um Conversador que "chama" o Operador devolveria o
  // problema inteiro: voltaria a depender de o modelo lembrar, e o turno em que
  // ele não achasse necessário seria um lead parado no funil, em silêncio.
  //
  // Depois do checkpoint porque a declaração É o insumo do Operador; enfileirar
  // antes criaria uma corrida em que ele leria o checkpoint do turno ANTERIOR e
  // agiria sobre um turno que não é o seu.
  //
  // Fire-and-forget: falha ao enfileirar NÃO derruba um turno que já respondeu
  // ao cliente. O `sourceEventId` é o job do Conversador, então o retry da fila
  // não gera um segundo Operador para o mesmo turno.
  const disparo = decidirSeEnfileiraOperador({
    temAgentePublicado: agentConfig !== null,
    papelLigado: agentConfig?.operatorEnabled ?? false,
  });
  if (!disparo.enfileira) {
    runLog.info('turno do operador não enfileirado', { porque: disparo.porque });
  } else {
    try {
      const { deduped } = await enqueueJob(pool, tenantId, {
        kind: 'operator_turn',
        leadId,
        sourceEventId: job.id,
        payload: {
          conversation_id: conversationId,
          origin_job_id: job.id,
          agent_id: agentConfig?.agentId ?? null,
        },
      });
      runLog.info('turno do operador enfileirado', { deduped });
    } catch (err) {
      runLog.error('turno do operador NÃO foi enfileirado (o turno segue)', {
        error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
      });
      // O CATCH TINHA A DOUTRINA CERTA E A CONCLUSÃO ERRADA.
      //
      // "O aviso não pode derrubar o turno que já respondeu ao cliente" está certo.
      // "Então basta um log" não: o enfileiramento é o ÚNICO mecanismo que garante o
      // disparo do papel, e falhar aqui significa que a promessa que o Conversador
      // acabou de fazer não terá dono e ninguém vai saber.
      //
      // É a mesma lição que `inbound-turn.ts` já aplicou no catch das capacidades MCP,
      // onde o comentário diz que a versão anterior "dizia 'o humano vê o log'. Não
      // vê." Lição aplicada numa ocorrência e não na irmã.
      //
      // Só quando HÁ promessa: sem ela o Operador teria decidido "nada a fazer", e
      // item sem ação é ruído — ruído ensina a ignorar a Central.
      const promessas = promessasEmAberto(content.declaracao ?? null);
      if (promessas.length > 0) {
        try {
          await insertInboxItem(
            pool,
            tenantId,
            {
              kind: 'promise_unfulfilled',
              severity: 'warn',
              title: 'Um retorno prometido a um cliente ficou sem dono',
              body:
                'O assistente prometeu algo a esta pessoa nesta conversa e o passo que registra ' +
                'o cumprimento não chegou a ser agendado. Abra a conversa, veja o que foi ' +
                'combinado e cumpra você mesmo.',
              refKind: 'conversation',
              refId: conversationId,
            },
            'kind_e_ref',
          );
        } catch (erroDoAviso) {
          runLog.error('aviso de promessa sem dono não foi gravado', {
            error: (erroDoAviso instanceof Error
              ? erroDoAviso.message
              : String(erroDoAviso)
            ).slice(0, 120),
          });
        }
      }
    }
  }
}

async function registrarNaTimeline(
  fim: FimDoTurno,
  checkpointAnterior: LeadCheckpointRow | null,
): Promise<void> {
  const { pool, runLog, tenantId, leadId, job, agentConfig, idiomaDaOrg, content, closing } = fim;
  const mudanca = diffCheckpoint(
    checkpointAnterior
      ? {
          commitments: (checkpointAnterior.commitments ?? []) as string[],
          objections: (checkpointAnterior.objections ?? []) as string[],
          next_action: checkpointAnterior.next_action ?? null,
          rolling_summary: checkpointAnterior.rolling_summary ?? null,
        }
      : null,
    content,
    idiomaDaOrg,
  );

  if (mudanca.emit) {
    try {
      const r = await emitAgentActivityForContact({
        pool,
        organizationId: tenantId,
        contactId: leadId,
        type: 'ai_turn',
        sourceModule: 'agent',
        sourceId: job.id,
        // O lastro é a chamada de modelo que PRODUZIU este checkpoint
        // (llm_calls.id). Sem ele a linha entraria como 'system' e perderia a
        // autoria justamente no evento mais "de IA" que existe.
        ...(closing.callId ? { evidence: { llm_call_ids: [closing.callId] } } : {}),
        ...(agentConfig?.agentId ? { agentId: agentConfig.agentId } : {}),
        reason: mudanca.reason,
        payload: {
          added_commitments: mudanca.addedCommitments,
          added_objections: mudanca.addedObjections,
          next_action_changed: mudanca.nextActionChanged,
        },
      });
      if (!r.routed) {
        runLog.info('checkpoint sem negócio para pendurar: registrado no event_log', {
          reason: r.reason,
        });
      }
    } catch (err) {
      // A timeline do turno não pode derrubar o turno.
      runLog.error('falha ao registrar atividade de checkpoint (segue)', {
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}

async function recalcularNotaDoNegocio(fim: FimDoTurno): Promise<void> {
  const { pool, runLog, tenantId, leadId } = fim;
  // ── A NOTA DO NEGÓCIO ──────────────────────────────────────────────────────
  //
  // O turno acabou de mexer em TUDO que a fórmula lê: compromissos e objeções
  // (o checkpoint acima) e a qualificação BANT (`lead_state`, escrita pelo
  // update_lead_state do modelo). Recalcular aqui é recalcular no instante em
  // que os sinais mudaram — não há evento melhor.
  //
  // ⚠️ POR QUE ISTO EXISTE: `recalculaScoreDoLead` estava escrita, testada e
  // com constraint no banco exigindo o `reason` — e SEM UM ÚNICO CHAMADOR no
  // repositório inteiro. Nenhuma nota jamais foi calculada. O modo de falha era
  // mudo: o card simplesmente não mostrava número, e "não tem nota ainda" é
  // indistinguível de "ninguém nunca calcula".
  //
  // Fora do `if (mudanca.emit)` DE PROPÓSITO: o BANT muda em turnos que não
  // mexem no checkpoint, e esses turnos também mudam a nota. Amarrar o cálculo
  // à emissão da atividade faria a nota envelhecer em silêncio — o mesmo
  // defeito, um andar acima.
  //
  // Falha aqui não derruba o turno: nota é derivado, e o próximo turno
  // recalcula. O que não pode é o cliente ficar sem resposta por causa dela.
  try {
    const alvo = await resolveActiveLeadForContact(
      (
        await pool.query<LeadCandidate>(
          `select l.id, l.organization_id, l.pipeline_id, l.status,
                l.last_activity_at, l.created_at
           from crm_leads l
          where l.organization_id = $1 and l.contact_id = $2`,
          [tenantId, leadId],
        )
      ).rows,
    );
    if (alvo.routed) {
      const r = await recalculaScoreDoLead(pool, tenantId, alvo.leadId);
      runLog.info('score do negócio recalculado', {
        lead_id: alvo.leadId,
        gravou: r.gravou,
        ...(r.motivo !== undefined ? { motivo: r.motivo } : {}),
      });
    }
  } catch (err) {
    runLog.error('falha ao recalcular score (segue)', {
      error: err instanceof Error ? err.name : 'unknown',
    });
  }
}

async function registrarDivergenciaDeEstagio(fim: FimDoTurno): Promise<void> {
  const { pool, runLog, tenantId, leadId, job, stageSuggestion, confirmedStage, goldenCandidates } = fim;
  // F3-11: divergência classificador×modelo. O classificador sugeriu um estágio; se o
  // modelo confirmou (via update_lead_state — a máquina F2-10) um estágio DIFERENTE, o
  // desacordo vira candidato ao golden set (linha em `golden_candidates` — mesma tabela
  // da F3-09, migration 0428). Sem sugestão, sem confirmação, ou concordância ⇒ nenhuma
  // linha (zero divergência).
  if (
    goldenCandidates &&
    stageSuggestion !== null &&
    confirmedStage !== null &&
    stageSuggestion !== confirmedStage
  ) {
    await recordStageDivergenceCandidate(
      pool,
      {
        tenantId,
        leadId,
        jobId: job.id,
        divergence: { suggested: stageSuggestion, confirmed: confirmedStage },
      },
      runLog,
    );
  }
}
