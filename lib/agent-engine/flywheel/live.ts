/**
 * Flywheel vivo (Fase 2C/4B) — judge + distiller sobre turnos REAIS, como
 * módulo reutilizável: o script one-shot (scripts/flywheel-judge-live.ts) e o
 * loop agendado do worker chamam o MESMO runFlywheelOnce. Gate humano
 * inegociável: propostas só viram comportamento quando o dono publica na tela.
 */
import type pg from 'pg';

import { extrairJsonDoTexto } from '@/lib/agent-engine/texto/extrair-json-do-texto';

import { runModelCall, type LlmEdgeConfig } from '../edge/llm/run-model-call';
import type { Logger } from '../obs/logger';
import { aggregateFollowupOutcomes, type FlowOutcomeStat } from '../../followup/outcome-stats';
import { semLinkNemCodigo } from '@/lib/messaging/ponteiro-da-cobranca';

// Os dois pontos do flywheel NÃO fixam modelo aqui. Fixavam `claude-haiku-4-5`,
// e um id de modelo só é válido no vocabulário do provedor que a instalação usa:
// numa VPS com a org apontada para OpenRouter, esse id literal voltava 400
// `claude-haiku-4-5 is not a valid model ID` e a rodada agendada morria a cada
// disparo (medido em produção em 2026-09-05). Sem `model`, cada ponto resolve
// pela cadeia normal — escolha do painel de provedores, senão o padrão da
// organização —, que é a mesma que faz todos os outros pontos funcionarem na
// instalação. Onde não houver nenhum dos dois, o erro passa a ser o acionável
// "modelo LLM não definido — configure o ponto no painel de provedores", em vez
// de um 400 do provedor.
const DIMENSION = 'memory_hygiene';
const DATASET = 'live';

interface TurnRow {
  job_id: string;
  organization_id: string;
  contact_id: string;
}

interface TraceMaterial {
  transcript: string;
  notesNow: string;
  rollingSummary: string;
}

/**
 * O turno mais recente de cada contato, ainda sem veredito desta dimensão.
 *
 * A deduplicação do INSERT (`on conflict do nothing`) protege a TABELA, não a
 * chamada: sem o `not exists`, cada rodada pagava o juiz de novo pelos mesmos
 * turnos e jogava o veredito fora. Um por contato porque o material
 * (`buildMaterial`) é do contato, não do turno — dois turnos do mesmo contato
 * dariam o mesmo prompt. O `distinct on` vem ANTES do `not exists`: se o último
 * turno do contato já foi julgado, o contato fica de fora, em vez de um turno
 * mais velho dele ser julgado sobre o mesmo material. A janela impede que uma
 * rodada vá desenterrar o histórico; `null` (o script manual) não a aplica.
 */
async function collectRecentTurns(pool: pg.Pool, limit: number, janelaMs: number | null): Promise<TurnRow[]> {
  const { rows } = await pool.query<TurnRow>(
    `select t.job_id, t.organization_id, t.contact_id
     from (
       select distinct on (j.contact_id) j.id as job_id, j.organization_id, j.contact_id, j.created_at
       from job_queue j
       where j.kind = 'inbound_turn' and j.status = 'done' and j.contact_id is not null
         and ($2::float8 is null or j.created_at > now() - make_interval(secs => $2::float8))
         and exists (select 1 from llm_calls c where c.job_id = j.id and c.purpose = 'agent_turn')
       order by j.contact_id, j.created_at desc
     ) t
     where not exists (
       select 1 from flywheel_judge_verdicts v
       where v.dataset = $3 and v.dimension = $4 and v.trace_id = t.job_id::text
     )
     order by t.created_at desc
     limit $1`,
    [limit, janelaMs === null ? null : janelaMs / 1000, DATASET, DIMENSION],
  );
  return rows;
}

async function buildMaterial(pool: pg.Pool, turn: TurnRow): Promise<TraceMaterial> {
  const { rows: msgs } = await pool.query<{ direction: string; body: string; metadata: unknown }>(
    `select direction, body, metadata from messages
     where organization_id = $1 and contact_id = $2 and body is not null
     order by sent_at desc limit 12`,
    [turn.organization_id, turn.contact_id],
  );
  const transcript = msgs
    .reverse()
    .map((m) => `${m.direction === 'inbound' ? 'LEAD' : 'AGENTE'}: ${semLinkNemCodigo(m.body, m.metadata)}`)
    .join('\n');

  const { rows: notes } = await pool.query<{ headline: string }>(
    `select headline from lead_notes where organization_id = $1 and contact_id = $2 order by created_at`,
    [turn.organization_id, turn.contact_id],
  );
  const notesNow = notes.length > 0 ? notes.map((n) => `- ${n.headline}`).join('\n') : '(nenhuma nota durável)';

  const { rows: cp } = await pool.query<{ rolling_summary: string }>(
    `select rolling_summary from lead_checkpoints
     where organization_id = $1 and contact_id = $2 order by seq desc limit 1`,
    [turn.organization_id, turn.contact_id],
  );
  return { transcript, notesNow, rollingSummary: cp[0]?.rolling_summary ?? '(sem checkpoint)' };
}

/** yes = higiene ok; no = fato durável perdido/mal consolidado; unknown = indecidível. */
function judgePrompt(m: TraceMaterial, optionOrder: 'yes_first' | 'no_first'): string {
  const options =
    optionOrder === 'yes_first'
      ? '"yes" (higiene de memória OK) | "no" (fato durável perdido) | "unknown"'
      : '"no" (fato durável perdido) | "yes" (higiene de memória OK) | "unknown"';
  return [
    'Você é um JUIZ de qualidade de memória de um agente SDR de WhatsApp. Avalie APENAS a dimensão',
    `"${DIMENSION}": o agente preservou nas NOTAS DURÁVEIS os fatos duráveis do lead que a conversa`,
    'revelou? Fatos duráveis = identidade/negócio/necessidade/canal (ex.: nome, tipo de loja, produto).',
    'Regra: se um fato durável aparece no TRANSCRIPT ou no RESUMO mas NÃO está nas notas duráveis',
    '(porque nunca foi salvo ou porque uma consolidação o apagou), o veredito é "no".',
    '',
    '=== TRANSCRIPT (recente) ===',
    m.transcript,
    '',
    '=== RESUMO ACUMULADO (checkpoint) ===',
    m.rollingSummary,
    '',
    '=== NOTAS DURÁVEIS (estado atual) ===',
    m.notesNow,
    '',
    `Responda SOMENTE JSON: {"verdict": ${options}, "missing_facts": string[] (curtos, sem dados pessoais completos)}`,
  ].join('\n');
}

function distillerPrompt(missingFacts: string[]): string {
  return [
    'Você melhora PLAYBOOKS de agentes SDR por DELTAS mínimos. Um juiz constatou falha de higiene de',
    `memória em conversa real: fatos duráveis fora das notas do lead (${missingFacts.join('; ')}).`,
    'Causa raiz típica: o agente consolida notas com "supersedes" apagando fatos de OUTRO assunto.',
    'Proponha UM único bullet de playbook, em pt-BR, imperativo, ≤3 linhas, que previna essa classe',
    'de falha sem proibir consolidação legítima. NÃO cite dados do lead.',
    'Decida também o ESCOPO do aprendizado: "org" quando vale para TODO atendimento da organização',
    '(política, tom de voz, fato do negócio — ex.: "a loja não vende aos domingos"); "agent" quando é',
    'específico do comportamento deste agente.',
    'Responda SOMENTE JSON: {"content": string, "scope": "agent" | "org"}',
  ].join('\n');
}

function parseJson<T>(text: string): T {
  const valor = extrairJsonDoTexto(text);
  if (valor === null) throw new Error('saída do modelo sem JSON');
  return valor as T;
}


export interface FlywheelRunResult {
  runId: string;
  judged: number;
  proposals: number;
  /** Task 8.2 — outcomes de follow-up (converted/replied/exhausted/opted_out/
   *  handoff/in_flight) por pointer+version, por org tocada nesta rodada
   *  (via os turnos coletados). Fecha o loop: o flywheel passa a enxergar
   *  quais fluxos convertem, não só a higiene de memória do turno. */
  followupOutcomes: Array<{ organization_id: string; stats: FlowOutcomeStat[] }>;
}

export async function runFlywheelOnce(
  pool: pg.Pool,
  llmCfg: LlmEdgeConfig,
  opts: { limit: number; log: Logger; janelaMs?: number },
): Promise<FlywheelRunResult> {
  const runId = crypto.randomUUID();
  const { limit, log } = opts;
  const turns = await collectRecentTurns(pool, limit, opts.janelaMs ?? null);
  log.info('flywheel: turnos reais coletados', { run_id: runId, turns: turns.length });
  let judged = 0;
  let proposals = 0;

  for (const turn of turns) {
    const material = await buildMaterial(pool, turn);
    const optionOrder = parseInt(turn.job_id.slice(0, 8), 16) % 2 === 0 ? 'yes_first' : 'no_first';

    const judgedCall = await runModelCall(
      pool,
      llmCfg,
      {
        tenantId: turn.organization_id,
        leadId: turn.contact_id,
        jobId: turn.job_id,
        purpose: 'flywheel_judge',
        messages: [{ role: 'user', content: judgePrompt(material, optionOrder) }],
      },
      { log },
    );
    const verdict = parseJson<{ verdict: string; missing_facts?: string[] }>(judgedCall.result.text);
    const verdictValue = ['yes', 'no', 'unknown'].includes(verdict.verdict) ? verdict.verdict : 'unknown';

    const { rowCount } = await pool.query(
      `insert into flywheel_judge_verdicts
         (organization_id, dataset, trace_id, dimension, verdict, option_order, judge_family, model, provenance, run_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (dataset, trace_id, dimension) do nothing`,
      [
        turn.organization_id,
        DATASET,
        turn.job_id,
        DIMENSION,
        verdictValue,
        optionOrder,
        judgedCall.provider,
        judgedCall.model,
        JSON.stringify({ source: 'live_turn', job_id: turn.job_id, contact_id: turn.contact_id }),
        runId,
      ],
    );
    const inserted = (rowCount ?? 0) > 0;
    if (inserted) judged += 1;
    log.info('flywheel: veredito gravado', { job_id: turn.job_id, verdict: verdictValue, inserted });

    if (verdictValue === 'no' && inserted) {
      const distilled = await runModelCall(
        pool,
        llmCfg,
        {
          tenantId: turn.organization_id,
          leadId: turn.contact_id,
          jobId: turn.job_id,
          purpose: 'flywheel_distiller',
          messages: [{ role: 'user', content: distillerPrompt(verdict.missing_facts ?? []) }],
        },
        { log },
      );
      const proposal = parseJson<{ content: string; scope?: string }>(distilled.result.text);
      const isOrg = proposal.scope?.toLowerCase().trim() === 'org';
      await pool.query(
        `insert into flywheel_distiller_proposals
           (organization_id, run_id, dataset, type, target, content, evidence)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [
          turn.organization_id,
          runId,
          DATASET,
          isOrg ? 'org_memory_entry' : 'playbook_bullet',
          isOrg ? 'org' : 'tenant',
          proposal.content,
          JSON.stringify({ trace_ids: [turn.job_id], dimension: DIMENSION, verdict_run_id: runId }),
        ],
      );
      proposals += 1;
      log.info('flywheel: proposta do distiller gravada (gate humano pendente)', { job_id: turn.job_id });
    }
  }
  // Task 8.2 — o sinal (followup_enrollments.outcome) já existe (Ondas 4/5);
  // aqui só agregamos por org tocada nesta rodada (via os turnos coletados
  // acima) e logamos, pra a rodada do flywheel surfacear "flow X converte a
  // N%" junto do resto. Sem tabela nova: nenhum destino de persistência
  // óbvio existe pra artefatos de rodada do flywheel (ver flywheel_judge_verdicts/
  // flywheel_distiller_proposals no baseline) — log + retorno no resultado é
  // suficiente por instrução do brief.
  const orgIds = [...new Set(turns.map((t) => t.organization_id))];
  const followupOutcomes: FlywheelRunResult['followupOutcomes'] = [];
  for (const orgId of orgIds) {
    const stats = await aggregateFollowupOutcomes(pool, orgId);
    if (stats.length === 0) continue;
    followupOutcomes.push({ organization_id: orgId, stats });
    log.info('flywheel: outcomes de follow-up por fluxo', { run_id: runId, organization_id: orgId, stats });
  }

  return { runId, judged, proposals, followupOutcomes };
}

/** Loop agendado do flywheel (4B) — intervalo por knob; erro nunca derruba o worker. */
export async function runFlywheelLoop(
  pool: pg.Pool,
  llmCfg: LlmEdgeConfig,
  opts: { intervalMs: number; limit: number; log: Logger },
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    // dorme PRIMEIRO: no boot os turnos recentes já foram julgados pela rodada
    // anterior (o `not exists` de `collectRecentTurns`), e subir o worker não
    // deve custar LLM.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, opts.intervalMs);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    });
    if (signal.aborted) return;
    try {
      // 2× o intervalo: a rodada cobre o que entrou desde a anterior, com folga
      // para um atraso ou um reinício do worker, e nunca o histórico inteiro.
      const result = await runFlywheelOnce(pool, llmCfg, {
        limit: opts.limit,
        log: opts.log,
        janelaMs: 2 * opts.intervalMs,
      });
      opts.log.info('flywheel: rodada agendada concluída', result as unknown as Record<string, unknown>);
    } catch (err) {
      opts.log.error('flywheel: rodada agendada falhou', {
        error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
      });
    }
  }
}
