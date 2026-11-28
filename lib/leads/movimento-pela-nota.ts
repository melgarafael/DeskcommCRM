import { buildLeadActivityRow } from "@/lib/leads/activity-emitter";
import type { Queryable } from "@/lib/agent-engine/queue/queue";
import type { ScoreBand } from "@/lib/kanban/score-band";
import { logger } from "@/lib/logger";

/**
 * O MOVIMENTO DO CARD PELA NOTA (issue #5347, parte 1 de 3).
 *
 * A nota (`crm_lead_scores.ai_probability`) era calculada e não movia nada:
 * 41 leads parados em "Em qualificação" porque o script externo do dono do funil
 * fazia o trabalho que o produto não fazia. Este módulo é a peça DO PRODUTO:
 * quem recalcula a faixa decide, na mesma passada, se o card anda.
 *
 * ═══ OPT-IN POR SLUG, COMO O HANDOFF (e pelas mesmas razões) ═══
 *
 * O tenant nomeia as etapas dele. `interesse-real` e `sem-resposta` são SLUGS
 * (`uniq_crm_stages_pipeline_slug`), não nomes: o funil sem a etapa declarada
 * não muda de comportamento nenhum, e `sem_etapa` é resposta legítima, igual ao
 * `sem_mapeamento` de `agent-stage-sync.ts` e ao `sem_etapa_de_handoff` de
 * `handoff-stage-move.ts`. Inventar destino por posição ou por nome aproximado
 * moveria o card para um lugar que ninguém escolheu.
 *
 * ═══ O QUE FICA DE FORA, DE PROPÓSITO (parte 1 ≠ a família inteira) ═══
 *
 *   - o piso anti-flood e as horas do silêncio são a parte 3 (#5356) — aqui NÃO
 *     há limiar de tempo: "contatado sem resposta" é o FATO (houve saída, nunca
 *     houve entrada), e o relógio que decide quando isso vira incômodo é outra
 *     issue;
 *   - a nota como campo de condição das regras (#5355) e o gatilho
 *     `lead.score_band_changed` (#5354) são a automação do operador; este módulo
 *     é o caminho interno, e a trava de idempotência dele é a PRÓPRIA etapa de
 *     destino: card já no lugar, nada a escrever.
 *
 * ═══ IDEMPOTÊNCIA ═══
 *
 * O score recalcula a cada turno e a faixa pode não ter mudado — e mover de
 * novo a cada recálculo seria o piscar que a histerese de `score-band.ts` veio
 * impedir. Duas travas, nenhuma tabela nova:
 *   - a faixa QUENTE só move quando MUDOU para quente (a gravação anterior já
 *     era quente → `ja_esta_la` da decisão, e um card quente nunca é puxado de
 *     volta para "sem-resposta");
 *   - o `update` leva o estágio de ORIGEM na cláusula WHERE (a mesma trava
 *     otimista do handoff): quem moveu o card à mão entre a leitura e a escrita
 *     vence, e a segunda rodada não encontra o padrão.
 *
 * Nunca move para etapa de ganho/perda: a faixa aquece o funil, não fecha
 * negócio — fechar continua exigindo humano (a doutrina do motivo da perda).
 */

/** Slug da etapa de destino para a faixa QUENTE (o "Interesse real" do funil). */
export const SLUG_ETAPA_INTERESSE_REAL = "interesse-real";
/** Slug da etapa de destino para "contatado sem resposta" (houve saída, nunca entrada). */
export const SLUG_ETAPA_SEM_RESPOSTA = "sem-resposta";

export const SLUGS_DO_MOVIMENTO_PELA_NOTA = [
  SLUG_ETAPA_INTERESSE_REAL,
  SLUG_ETAPA_SEM_RESPOSTA,
] as const;

export type MotivoDoMovimentoPelaNota = "faixa_quente" | "contatado_sem_resposta";

export interface ContextoDaDecisao {
  /** A faixa gravada ANTES deste recálculo (`crm_lead_scores.ai_probability_band`). */
  bandAnterior: ScoreBand | null;
  /** A faixa recém-calculada; `null` quando o recálculo não tem faixa (nota apagada). */
  bandNova: ScoreBand | null;
  /** Etapa atual do card (`crm_leads.stage_id`). */
  stageAtual: string;
  /** Id da etapa `interesse-real` do funil, ou `null` quando o tenant não a declarou. */
  etapaInteresseReal: string | null;
  /** Id da etapa `sem-resposta` do funil, ou `null` quando não declarada. */
  etapaSemResposta: string | null;
  /** Houve mensagem SAÍDA do contato e NENHUMA ENTRADA desde sempre. */
  contatadoSemResposta: boolean;
}

/**
 * A decisão, PURA: a idempotência mora aqui, e é isso que o teste prende.
 *
 * Faixa que mudou para quente vence a "sem-resposta": um lead que aqueceu não
 * volta para a vala dos que não respondem. E se ele JÁ está na etapa quente, a
 * resposta é `null` — não `sem-resposta` de castigo — porque o recálculo
 * seguinte repetiria o movimento anterior se a faixa parada no destino abrisse
 * a segunda regra.
 */
export function decideMovimentoPelaNota(c: ContextoDaDecisao): {
  etapaId: string;
  motivo: MotivoDoMovimentoPelaNota;
} | null {
  // Faixa quente CONFIRMADA (não cruzada): nada a fazer. Sem isto, a segunda
  // regra puxaria de volta para a vala o card que a própria nota colocou em
  // `interesse-real` — e faixa parada é recálculo todo dia, o piscar voltaria.
  if (c.bandNova === "quente" && c.bandAnterior === "quente") return null;
  if (
    c.bandNova !== null &&
    c.bandNova !== c.bandAnterior &&
    c.bandNova === "quente" &&
    c.etapaInteresseReal
  ) {
    return c.etapaInteresseReal === c.stageAtual
      ? null
      : { etapaId: c.etapaInteresseReal, motivo: "faixa_quente" };
  }
  if (c.contatadoSemResposta && c.etapaSemResposta && c.etapaSemResposta !== c.stageAtual) {
    return { etapaId: c.etapaSemResposta, motivo: "contatado_sem_resposta" };
  }
  return null;
}

export interface ResultadoDoMovimento {
  moveu: boolean;
  motivo:
    | "movido"
    | "sem_etapa"
    | "ja_esta_la"
    | "sem_contato"
    | "conflito_humano"
    | "falha_de_escrita"
    | "indisponivel";
}

const SEM_MOVIMENTO: ResultadoDoMovimento = { moveu: false, motivo: "sem_etapa" };

export interface LeadParaMovimento {
  leadId: string;
  contactId: string | null;
  pipelineId: string;
  stageId: string;
  bandAnterior: ScoreBand | null;
  bandNova: ScoreBand;
}

/**
 * Lê o que falta, decide e escreve: o card anda UMA vez, com rastro na
 * timeline (`actor_kind = 'system'`, como o `agent-stage-sync` faz — a
 * automação que move assina como sistema, nunca como pessoa).
 *
 * Roda sobre o MESMO `Queryable` do score-writer (pg), fora do Supabase: a
 * nota é recalculada no turno do agente, que já tem o pool na mão. Falha aqui
 * não derruba o recálculo — nota é derivado, o card anda na próxima passada.
 */
export async function moverLeadPelaNota(
  db: Queryable,
  organizationId: string,
  lead: LeadParaMovimento,
): Promise<ResultadoDoMovimento> {
  try {
    const { rows: etapas } = await db.query<{ id: string; slug: string }>(
      `select id, slug
         from crm_stages
        where organization_id = $1
          and pipeline_id = $2
          and is_archived = false
          and is_won = false
          and is_lost = false
          and slug = any($3)`,
      [organizationId, lead.pipelineId, [...SLUGS_DO_MOVIMENTO_PELA_NOTA]],
    );
    const etapaInteresseReal =
      etapas.find((e) => e.slug === SLUG_ETAPA_INTERESSE_REAL)?.id ?? null;
    const etapaSemResposta = etapas.find((e) => e.slug === SLUG_ETAPA_SEM_RESPOSTA)?.id ?? null;
    if (!etapaInteresseReal && !etapaSemResposta) return SEM_MOVIMENTO;

    // A pergunta "contatado sem resposta" só importa se a etapa existe: sem
    // destino declarado o funil inteiro segue intocado, e a leitura não paga.
    let contatadoSemResposta = false;
    if (etapaSemResposta && lead.contactId) {
      const { rows } = await db.query<{ contatado: boolean | null; respondeu: boolean | null }>(
        `select bool_or(last_outbound_at is not null) as contatado,
                bool_or(last_inbound_at is not null) as respondeu
           from conversations
          where organization_id = $1 and contact_id = $2`,
        [organizationId, lead.contactId],
      );
      contatadoSemResposta = rows[0]?.contatado === true && rows[0]?.respondeu !== true;
    }

    const decisao = decideMovimentoPelaNota({
      bandAnterior: lead.bandAnterior,
      bandNova: lead.bandNova,
      stageAtual: lead.stageId,
      etapaInteresseReal,
      etapaSemResposta,
      contatadoSemResposta,
    });
    if (!decisao) {
      // Nada a escrever. `ja_esta_la` quando o card já dorme num dos destinos
      // declarados (o recálculo confirmou a faixa, não moveu nada); `sem_etapa`
      // quando o funil simplesmente não tem para onde — os dois são estados
      // legítimos, e nenhum é silêncio: quem chama loga o motivo.
      const jaEmDestino =
        lead.stageId === etapaInteresseReal || lead.stageId === etapaSemResposta;
      return { moveu: false, motivo: jaEmDestino ? "ja_esta_la" : "sem_etapa" };
    }

    const { rows: atualizadas } = await db.query<{ id: string }>(
      `update crm_leads
          set stage_id = $3, updated_at = now()
        where id = $1 and stage_id = $2 and status = 'open'
        returning id`,
      [lead.leadId, lead.stageId, decisao.etapaId],
    );
    if (atualizadas.length === 0) return { moveu: false, motivo: "conflito_humano" };

    const { rows: destino } = await db.query<{ name: string }>(
      "select name from crm_stages where id = $1",
      [decisao.etapaId],
    );
    const nome = destino[0]?.name ?? "";
    const motivoLegivel =
      decisao.motivo === "faixa_quente"
        ? `Movido para ${nome} pela nota: o negócio chegou à faixa quente`
        : `Movido para ${nome}: contatado e sem nenhuma resposta`;

    await db.query(
      `insert into crm_lead_activities
         (organization_id, lead_id, contact_id, type, source_module, source_id,
          actor_kind, actor_agent_id, performed_by_user_id, reason, evidence, payload)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      (() => {
        const row = buildLeadActivityRow({
          organizationId,
          leadId: lead.leadId,
          contactId: lead.contactId,
          type: "stage_changed",
          sourceModule: "leads.score-writer",
          sourceId: null,
          actor: { type: "webhook_source", id: "leads.score-writer" },
          reason: motivoLegivel,
          evidence: null,
          payload: {
            motivo: decisao.motivo,
            faixa_anterior: lead.bandAnterior,
            faixa_nova: lead.bandNova,
            from_stage_id: lead.stageId,
            to_stage_id: decisao.etapaId,
          },
        });
        return [
          row.organization_id,
          row.lead_id,
          row.contact_id,
          row.type,
          row.source_module,
          row.source_id,
          row.actor_kind,
          row.actor_agent_id,
          row.performed_by_user_id,
          row.reason,
          row.evidence ? JSON.stringify(row.evidence) : null,
          JSON.stringify(row.payload),
        ];
      })(),
    );

    return { moveu: true, motivo: "movido" };
  } catch (err) {
    logger.warn("[movimento-pela-nota] movimento dispensado (nota segue gravada)", {
      lead_id: lead.leadId,
      organization_id: organizationId,
      error: err instanceof Error ? err.name : "unknown",
    });
    return { moveu: false, motivo: "indisponivel" };
  }
}
