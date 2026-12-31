/**
 * A capacidade de avançar o funil usa a mesma operação nos dois papéis.
 *
 * A seleção publicada continua sendo crm_move_lead_stage; só a mão do
 * Operador troca essa ferramenta pela nativa. crm_update_lead permanece para
 * descrição, valor e outros campos próprios: não substitui o estado canônico.
 * Sem etapa mapeada não há segunda escrita por CRM para contornar o espelho.
 */
import { z } from 'zod';
import type pg from 'pg';

import { guardServiceEffect } from '@/lib/atendimento/fronteira-server';
import type { Idioma } from '@/lib/i18n/idiomas';
import { catalogEntry } from '@/lib/mcp/tools/catalogo';
import type { CrmEdgeConfig } from '../edge/crm/mcp-client';
import type { ToolSet } from '../edge/llm/run-model-call';
import type { Logger } from '../obs/logger';
import type { PublishedAgentConfig } from './agent-config';
import { capacidadesEntreguesAoOperador, maoDoOperador } from './entrega-de-capacidade';
import { isLeadInHandoff } from './human-handoff';
import { AGENT_TOOL_DEFS } from './inbound-turn';
import { applyLeadStateUpdateAndMirror } from './lead-state-operation';
import { findForbiddenKey, LEAD_STAGE_TRANSITIONS, type LeadStage, type LeadStateRow } from './lead-state';
import { validateOperatorStateEvidence, type OperatorEvidence } from './operator-evidence';

export interface OperatorStateToolsInput {
  pool: pg.Pool;
  crmCfg: CrmEdgeConfig;
  agentConfig: PublishedAgentConfig;
  ids: { tenantId: string; leadId: string; jobId: string; conversationId: string };
  idioma: Idioma;
  log: Logger;
  evidence: OperatorEvidence;
}

/** A mesma seleção decide carregar a fonte e montar a mão: sem fonte órfã. */
export function operatorHasLeadStateCapability(agentConfig: PublishedAgentConfig): boolean {
  return capacidadesEntreguesAoOperador({
    operadorLigado: agentConfig.operatorEnabled,
    ferramentasDoOperador: maoDoOperador(agentConfig).toolIds,
  }).includes('update_lead_state');
}

export type OperatorStateExecutionResult = { ok: true } | { ok: false; code: string };

const OPERATOR_QUALIFICATION_FIELDS = ['budget', 'authority', 'need', 'timeline'] as const;
const operatorQualificationValue = z.string().max(300).nullable().optional()
  .describe('String registra o valor; null limpa explicitamente; omissão preserva o valor atual.');

/** Só os quatro null conhecidos mudam de representação; outros dados seguem para a recusa canônica. */
function adaptOperatorQualificationNulls(rawInput: unknown): unknown {
  if (rawInput === null || typeof rawInput !== 'object' || Array.isArray(rawInput)) return rawInput;
  const input = rawInput as Record<string, unknown>;
  const qualification = input.qualification;
  if (qualification === null || typeof qualification !== 'object' || Array.isArray(qualification)) return rawInput;
  const fields = qualification as Record<string, unknown>;
  const adapted = { ...fields };
  for (const field of OPERATOR_QUALIFICATION_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(fields, field) && fields[field] === null) adapted[field] = '';
  }
  return { ...input, qualification: adapted };
}

/** Runtime e prévias conferem a MESMA fonte antes de adaptar o contrato exclusivo do Operador. */
export function prepareOperatorStateUpdate(
  rawInput: unknown,
  evidence: OperatorEvidence,
):
  | { ok: true; payload: unknown }
  | { ok: false; error: { code: 'invalid_evidence' | 'invalid_payload'; message: string } } {
  const checked = validateOperatorStateEvidence(rawInput, evidence);
  if (!checked.ok) return checked;
  // Confere o argumento original: a cópia da fonte não pode esconder chaves perigosas.
  const forbidden = findForbiddenKey(rawInput);
  if (forbidden !== null) {
    return {
      ok: false,
      error: { code: 'invalid_payload', message: `Campo não permitido em update_lead_state: ${forbidden}.` },
    };
  }
  return { ok: true, payload: adaptOperatorQualificationNulls(checked.payload) };
}

/** Mesmo feedback no runtime e nas prévias; critérios vêm literalmente do funil autorizado. */
export function formatOperatorStateSuccess(
  update: { state: { stage: LeadStage } & Partial<Pick<LeadStateRow, 'qualification' | 'next_action'>>; message: string },
  evidence: OperatorEvidence,
) {
  const stages = evidence.ok ? evidence.stages : [];
  const validNextStages = LEAD_STAGE_TRANSITIONS[update.state.stage].filter((stage) =>
    stages.some((mapped) => mapped.agent_stage_hint === stage),
  );
  return {
    ok: true,
    status: 'estado_atualizado',
    stage: update.state.stage,
    ...('qualification' in update.state ? { qualification: update.state.qualification } : {}),
    ...('next_action' in update.state ? { next_action: update.state.next_action } : {}),
    valid_next_stages: validNextStages,
    next_stage_criteria: validNextStages.flatMap((stage) =>
      stages.filter((mapped) => mapped.agent_stage_hint === stage).map((mapped) => ({
        stage,
        name: mapped.name,
        criterion: mapped.description,
      })),
    ),
    ...(evidence.ok && evidence.catalogMatches?.length && validNextStages.length
      ? { sent_catalog_price_and_checkout: evidence.catalogMatches, instruction: 'Compare agora as mensagens indicadas com o critério da próxima etapa aberta. Se o critério foi cumprido, registre a etapa antes de encerrar.' }
      : {}),
    message: update.message,
  };
}

export function buildOperatorStateTools(input: OperatorStateToolsInput) {
  const mao = maoDoOperador(input.agentConfig);
  const tools: ToolSet = {};
  // Só resultado e código; argumento/citação do cliente não vai para este registro.
  const stateExecutionResults: OperatorStateExecutionResult[] = [];

  if (operatorHasLeadStateCapability(input.agentConfig)) {
    const stages = input.evidence.ok
      ? input.evidence.stages.flatMap(({ agent_stage_hint, name, description }) =>
          agent_stage_hint !== null && Object.hasOwn(LEAD_STAGE_TRANSITIONS, agent_stage_hint)
            ? [{ value: agent_stage_hint, name, criterion: description }]
            : [],
        )
      : [];
    const stageChoices = stages.map((stage) => stage.value);
    const stageSchema = stageChoices.length ? z.enum(stageChoices) : z.string();
    tools.update_lead_state = {
      ...AGENT_TOOL_DEFS.update_lead_state,
      description:
        'Registre a etapa que o atendimento atingiu e os fatos sustentados pelas mensagens citadas. ' +
        'Use o nome comercial e o critério configurado em stage para decidir. Quando mais de uma etapa ' +
        'foi cumprida, registre uma por chamada e continue a partir de next_stage_criteria. ' +
        'Omita stage para corrigir somente dados. Qualification exige fala do cliente. Compare cada ' +
        'campo já registrado com a fonte antes de terminar: em qualification, texto define, null limpa ' +
        'e omitir preserva. A resposta mostra os valores que ficaram após a atualização.',
      inputSchema: AGENT_TOOL_DEFS.update_lead_state.inputSchema.extend({
        stage: stageSchema.optional().describe(stages.length
          ? 'Próxima etapa atingida. Cada value identifica a etapa comercial name e segue exclusivamente seu criterion: ' +
            JSON.stringify(stages)
          : 'Nenhuma etapa mapeada neste atendimento. Omita stage.'),
        next_action: z.string().min(1).max(500).nullable().optional().describe(
          'Copie literalmente a frase da conversa que combina uma ação futura concreta. Inclua a mesma ' +
          'frase em evidence. Use null para retirar uma pendência resolvida e omita para preservar. ' +
          'Enviar uma oferta ou link não combina retorno nem confirmação de pagamento.',
        ),
        qualification: z.object({
          budget: operatorQualificationValue.describe(
            'Limite de gasto declarado pelo cliente. Se o budget existente guarda preferência ou preço ' +
            'da oferta, envie null para limpá-lo nesta chamada. Preserve um orçamento anterior válido.',
          ),
          authority: operatorQualificationValue,
          need: operatorQualificationValue,
          timeline: operatorQualificationValue,
        }).passthrough().optional(),
        evidence: z.array(z.object({
          message_id: z.string().min(1),
          quote: z.string().min(1).max(2000),
        }).strict()).min(1).max(8),
      }),
      execute: async (rawInput: unknown) => {
        try {
          const checked = prepareOperatorStateUpdate(rawInput, input.evidence);
          if (!checked.ok) {
            stateExecutionResults.push({ ok: false, code: checked.error.code });
            return checked;
          }

          // O Operador tem autoridade independente do lease do Conversador.
          // Por isso o veto humano é relido depois do modelo, além da fronteira.
          await guardServiceEffect();
          if (await isLeadInHandoff(input.pool, input.ids.tenantId, input.ids.leadId, {
            conversationId: input.ids.conversationId,
          })) {
            stateExecutionResults.push({ ok: false, code: 'handoff_humano' });
            return {
              ok: false,
              error: {
                code: 'handoff_humano',
                message: 'Uma pessoa assumiu este atendimento. Encerre o turno sem alterações.',
              },
            };
          }
          const update = await applyLeadStateUpdateAndMirror(
            input.pool,
            input.crmCfg,
            {
              tenantId: input.ids.tenantId,
              leadId: input.ids.leadId,
              jobId: input.ids.jobId,
            },
            checked.payload,
            {
              pipelineIds: input.agentConfig.pipelineIds,
              operationMode: input.agentConfig.operationMode,
              idioma: input.idioma,
              log: input.log,
            },
          );
          if (!update.ok) {
            stateExecutionResults.push({ ok: false, code: update.error.code });
            return update;
          }
          stateExecutionResults.push({ ok: true });
          return formatOperatorStateSuccess(update, input.evidence);
        } catch (error) {
          stateExecutionResults.push({ ok: false, code: 'execution_failed' });
          throw error;
        }
      },
    };
  }

  const mcpConfig = {
    ...mao,
    // Só remove a movimentação de CRM quando a nativa REAL foi montada.
    toolIds: mao.toolIds.filter((id) => id !== 'crm_move_lead_stage' || !tools.update_lead_state),
  };
  return {
    tools,
    toolIds: Object.keys(tools),
    mcpConfig,
    stateExecutionResults,
    // Desconhecida/remota não ganha suposição de leitura. Outras capacidades
    // publicadas mantêm sua autoridade; no conjunto só de leituras o token não escreve.
    mcpReadOnly: mcpConfig.toolIds.every((id) => catalogEntry(id)?.category === 'read'),
  };
}
