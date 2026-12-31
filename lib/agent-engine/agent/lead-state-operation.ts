/**
 * Atualização canônica do funil e seu espelho no CRM.
 *
 * Conversador e Operador compartilham o MESMO executor: delegar a capacidade
 * não pode abandonar qualification/next_action nem criar um segundo grafo.
 * Só um avanço explícito e válido dispara o espelho; reler ou reafirmar o
 * estado antigo nunca reposiciona um cartão movido pela equipe.
 */
import type { Idioma } from '@/lib/i18n/idiomas';
import type { CrmEdgeConfig } from '../edge/crm/mcp-client';
import { abreAvisoDoEspelhoRecusado, mirrorLeadStageToCrm } from '../edge/crm/move-lead-stage';
import type { Logger } from '../obs/logger';
import type { Queryable } from '../queue/queue';
import { applyLeadStateUpdate, type LeadStateUpdateResult } from './lead-state';

export async function applyLeadStateUpdateAndMirror(
  db: Queryable,
  crmCfg: CrmEdgeConfig,
  ids: { tenantId: string; leadId: string; jobId?: string | null },
  rawInput: unknown,
  options: {
    pipelineIds?: string[];
    operationMode?: 'automatic' | 'assisted';
    idioma: Idioma;
    log: Pick<Logger, 'warn'>;
  },
): Promise<LeadStateUpdateResult> {
  const update = await applyLeadStateUpdate(db, ids, rawInput);
  if (!update.ok || update.transition === null) return update;

  const mirror = await mirrorLeadStageToCrm(db, crmCfg, {
    tenantId: ids.tenantId,
    leadId: ids.leadId,
    toStage: update.transition.to,
    ...(options.operationMode !== undefined ? { operationMode: options.operationMode } : {}),
    ...(options.pipelineIds !== undefined ? { pipelineIds: options.pipelineIds } : {}),
    ...(update.transition.reason !== undefined ? { reason: update.transition.reason } : {}),
  });
  if (!mirror.ok) {
    // Falha do espelho não desfaz o estado canônico. A mesma decisão de aviso
    // da Central distingue configuração, concorrência humana e incidente.
    options.log.warn('espelho de stage no CRM falhou — harness mantido', {
      to_stage: update.transition.to,
      reason: mirror.reason,
    });
    await abreAvisoDoEspelhoRecusado(db, ids.tenantId, {
      ...(mirror.negocioId !== undefined ? { negocioId: mirror.negocioId } : {}),
      motivo: mirror.reason,
      detalhe: mirror.detail,
      etapaDeDestino: update.transition.to,
      ...(mirror.stageName !== undefined ? { etapaDoFunil: mirror.stageName } : {}),
      idioma: options.idioma,
    });
  }
  return update;
}
