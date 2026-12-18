import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { protecaoAgendaPg } from "@/lib/agenda/protecao-followup";
import { eventoDeMudancaDeFaixa } from "@/lib/automation/gatilho-de-faixa";
import { calculaScore, type SinaisDoLead } from "@/lib/leads/score-formula";
import { classifyRisk, resolveStageWindow } from "@/lib/leads/risk-radar";
import type { Queryable } from "@/lib/agent-engine/queue/queue";

/**
 * Lê os sinais de UM lead e grava (ou apaga) o score dele.
 *
 * É o núcleo do worker — a parte que decide e escreve. O laço que consome
 * `event_log` fica de fora de propósito: ele é infraestrutura de agendamento e
 * não tem regra nenhuma dentro, enquanto tudo o que pode estar errado mora
 * aqui. Separado assim, a decisão é testável sem fila e sem cron.
 *
 * NUNCA por trigger: trigger que calcula score faria o INSERT de qualquer
 * mensagem esperar pelo cálculo, e a doutrina do repo proíbe HTTP/regra pesada
 * dentro de transação de escrita.
 */
export interface ResultadoDaEscrita {
  leadId: string;
  gravou: boolean;
  /** Quando não gravou, o porquê — para o log, nunca para a tela. */
  motivo?: string;
}

export interface OpcoesDaEscrita {
  /**
   * `false` grava a nota SEM emitir `lead.score_band_changed`. Existe para um
   * chamador só: a análise retroativa do histórico importado
   * (`history-analysis.ts`), que foi aprovada com a condição de só ler e
   * anotar. A faixa gravada assim vira a "anterior" da próxima escrita, e a
   * próxima mudança ao vivo emite normalmente. Padrão: emite.
   */
  emitirMudancaDeFaixa?: boolean;
}

export async function recalculaScoreDoLead(
  db: Queryable,
  organizationId: string,
  leadId: string,
  agora = new Date(),
  opcoes: OpcoesDaEscrita = {},
): Promise<ResultadoDaEscrita> {
  const { rows } = await db.query<{
    status: "open" | "won" | "lost";
    contact_id: string | null;
    last_activity_at: string | null;
    created_at: string;
    expected_duration_hours: number | null;
    qualification: Record<string, unknown> | null;
    checkpoint_id: string | null;
    commitments: string[] | null;
    objections: string[] | null;
    band_anterior: "frio" | "morno" | "quente" | null;
  }>(
    `select l.status, l.contact_id, l.last_activity_at::text, l.created_at::text,
            s.expected_duration_hours,
            ls.qualification,
            ck.id as checkpoint_id, ck.commitments, ck.objections,
            sc.ai_probability_band as band_anterior
       from crm_leads l
       left join crm_stages s on s.id = l.stage_id
       left join lead_state ls
              on ls.contact_id = l.contact_id and ls.organization_id = l.organization_id
       left join lateral (
         select c.id, c.commitments, c.objections
           from lead_checkpoints c
          where c.contact_id = l.contact_id and c.organization_id = l.organization_id
          order by c.seq desc
          limit 1
       ) ck on true
       left join crm_lead_scores sc on sc.lead_id = l.id
      where l.organization_id = $1 and l.id = $2`,
    [organizationId, leadId],
  );
  const lead = rows[0];
  if (!lead) return { leadId, gravou: false, motivo: "lead_inexistente" };

  // Recência SEMPRE pelo classificador único — a fórmula recebe o bucket
  // pronto e não conhece hora nenhuma.
  const referencia = lead.last_activity_at ?? lead.created_at;
  const agenda = lead.contact_id ? await protecaoAgendaPg(db, organizationId, lead.contact_id, agora) : undefined;
  if (agenda?.motivo === "leitura_indisponivel") return { leadId, gravou: false, motivo: "agenda_indisponivel" };
  const risco = classifyRisk({
    agenda,
    lastActivityAt: new Date(referencia),
    now: agora,
    inFlight: false,
    window: resolveStageWindow({ expected_duration_hours: lead.expected_duration_hours }),
  }).bucket;

  const sinais: SinaisDoLead = {
    commitments: lead.commitments ?? [],
    objections: lead.objections ?? [],
    checkpointId: lead.checkpoint_id,
    qualification: lead.qualification ?? {},
    risco,
    status: lead.status,
    bandAnterior: lead.band_anterior,
  };

  // O idioma da organização: a razão é gravada e mostrada como veio. Falha de
  // leitura cai no padrão do produto — idioma nunca derruba a nota.
  const idioma = await db
    .query<{ locale: string | null }>("select locale from organizations where id = $1", [organizationId])
    .then((r) => normalizarIdioma(r.rows[0]?.locale ?? null))
    .catch(() => normalizarIdioma(null));
  const calculado = calculaScore(sinais, idioma);

  if (calculado.score === null || calculado.band === null) {
    // APAGA em vez de deixar o número velho. Score que deixou de ter lastro é
    // pior que score nenhum: continuaria na tela com cara de atual, e o lead
    // fechado é o caso óbvio disso.
    await db.query(
      `update crm_lead_scores
          set ai_probability = null, ai_probability_reason = null,
              ai_probability_evidence = '{}'::jsonb, ai_probability_at = null,
              ai_probability_band = null, ai_probability_band_since = null,
              updated_at = now()
        where organization_id = $1 and lead_id = $2`,
      [organizationId, leadId],
    );
    return { leadId, gravou: false, motivo: calculado.semSinal ?? "sem_score" };
  }

  // `band_since` só se move quando a FAIXA muda — é o que permite dizer "está
  // quente há dois dias" sem recalcular nada. Recalcular o mesmo score não
  // reinicia o relógio.
  await db.query(
    `insert into crm_lead_scores (
       lead_id, organization_id, ai_probability, ai_probability_reason,
       ai_probability_evidence, ai_probability_at, ai_probability_band,
       ai_probability_band_since, updated_at
     ) values ($1, $2, $3, $4, $5::jsonb, now(), $6, now(), now())
     on conflict (lead_id) do update
       set ai_probability = excluded.ai_probability,
           ai_probability_reason = excluded.ai_probability_reason,
           ai_probability_evidence = excluded.ai_probability_evidence,
           ai_probability_at = excluded.ai_probability_at,
           ai_probability_band = excluded.ai_probability_band,
           ai_probability_band_since = case
             when crm_lead_scores.ai_probability_band is distinct from excluded.ai_probability_band
             then now() else crm_lead_scores.ai_probability_band_since end,
           updated_at = now()`,
    [
      leadId,
      organizationId,
      calculado.score,
      calculado.reason,
      JSON.stringify(calculado.evidence),
      calculado.band,
    ],
  );

  // ── O ACONTECIMENTO: A FAIXA MUDOU (#5354) ────────────────────────────────
  //
  // O evento nasce AQUI, depois do upsert, por dois motivos que se completam:
  // (1) a faixa anterior e a nova são as mesmas que o upsert acabou de
  // comparar para mover `band_since` — uma fonte, não duas; (2) só se emite o
  // que foi GRAVADO: se a escrita falhou, não houve mudança de faixa de
  // verdade, e a regra não pode disparar sobre um fato que o banco não tem.
  //
  // Recálculo sem mudança NÃO emite — é o caso comum, e é o que separa "a
  // faixa mudou" de "a nota foi recalculada". Na próxima chamada a faixa lida
  // já é a nova, então a mesma faixa nunca é reemitida.
  //
  // Falha na emissão estoura, de propósito: o chamador (o turno, em
  // `inbound-turn.ts`) já trata "nota é derivado, não derruba o turno" — e um
  // `catch` mudo aqui viraria evento perdido sem rastro. Não há transação
  // envolvendo as duas escritas porque o score já está coerente sozinho; o
  // evento é consequência dele.
  const evento = eventoDeMudancaDeFaixa({
    leadId,
    contactId: lead.contact_id,
    bandAnterior: lead.band_anterior,
    bandNova: calculado.band,
    score: calculado.score,
  });
  if (evento && opcoes.emitirMudancaDeFaixa !== false) {
    // O evento sai pelo RPC do banco — `emit_event` resolve o contato pelo par
    // `(tipo, entidade)` em `fn_service_event_contact` e carimba a origem do
    // atendimento (`service_origin`) no instante da emissão. `insert into
    // event_log` direto pulava esse carimbo, e a regra "virou quente →
    // mandar WhatsApp" terminava `failed`/`service_boundary_stale` sem enviar
    // nada. Fica ANTES de qualquer retorno do movimento do card (#5404/#5347):
    // o evento descreve a mudança da faixa e não pode ser pulado por um
    // retorno cedo daquela fatia.
    await db.query(
      `select public.emit_event($1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
      [
        evento.eventType,
        evento.entityKind,
        evento.entityId,
        JSON.stringify(evento.payload),
        JSON.stringify({}),
        organizationId,
      ],
    );
  }

  return { leadId, gravou: true };
}

/**
 * As três faixas da nota, na ordem do funil. O banco grava a mesma palavra
 * (`ai_probability_band`), e a condição de follow-up compara contra ela — por
 * isso a lista mora ao lado de quem ESCREVE a nota, e não só de quem avalia.
 */
export const BANDAS_DA_NOTA = ["frio", "morno", "quente"] as const;
export type FaixaDaNota = (typeof BANDAS_DA_NOTA)[number];

/** O que o motor de follow-up lê como condição: o número e a faixa, nada mais. */
export interface NotaDoLead {
  ai_probability: number | null;
  ai_probability_band: FaixaDaNota | null;
}

/**
 * Normaliza a linha de `crm_lead_scores` para a condição. Lead sem nota, nota
 * fora de 0..100 e faixa que não é uma das três respondem `null` — quem avalia
 * transforma isso em `false` (`condicao-por-nota.ts`), nunca em "nota zero".
 */
export function normalizarNota(
  linha: { ai_probability?: unknown; ai_probability_band?: unknown } | null | undefined,
): NotaDoLead {
  const numero = linha?.ai_probability;
  const faixa = linha?.ai_probability_band;
  const nota =
    typeof numero === "number" && Number.isFinite(numero) && numero >= 0 && numero <= 100 ? numero : null;
  const limpa = typeof faixa === "string" ? faixa.trim().toLowerCase() : "";
  return {
    ai_probability: nota,
    ai_probability_band: (BANDAS_DA_NOTA as readonly string[]).includes(limpa) ? (limpa as FaixaDaNota) : null,
  };
}
