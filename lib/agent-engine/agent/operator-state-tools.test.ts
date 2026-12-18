import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import type { PublishedAgentConfig } from './agent-config';
import { AGENT_TOOL_DEFS } from './inbound-turn';
import { applyLeadStateUpdate } from './lead-state';
import type { OperatorEvidence } from './operator-evidence';

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  handoff: vi.fn(),
  update: vi.fn(),
}));
vi.mock('@/lib/atendimento/fronteira-server', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  guardServiceEffect: mocks.guard,
}));
vi.mock('./human-handoff', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  isLeadInHandoff: mocks.handoff,
}));
vi.mock('./lead-state-operation', () => ({
  applyLeadStateUpdateAndMirror: mocks.update,
}));

import { buildOperatorStateTools, formatOperatorStateSuccess, prepareOperatorStateUpdate, type OperatorStateToolsInput } from './operator-state-tools';

const IDS = {
  tenantId: '11000000-0000-4000-8000-000000000001',
  leadId: '11000000-0000-4000-8000-000000000002',
  jobId: '11000000-0000-4000-8000-000000000003',
  conversationId: '11000000-0000-4000-8000-000000000004',
};
const MESSAGE = '11000000-0000-4000-8000-000000000005';
const PIPELINE = '11000000-0000-4000-8000-000000000006';
const EVIDENCE: OperatorEvidence = {
  ok: true,
  checkpointId: '11000000-0000-4000-8000-000000000007',
  messages: [{
    id: MESSAGE, direction: 'inbound', author: 'Cliente', source: 'text',
    text: 'Quero só o Livro. Qual é o preço?', sentAt: '2026-11-29T16:47:20.000Z',
  }],
  stages: [],
};
const UPDATE = {
  qualification: { need: 'Prefere apenas Livro', budget: '' },
  evidence: [{ message_id: MESSAGE, quote: 'Quero só o Livro.' }],
};

function input(extra: Partial<PublishedAgentConfig> = {}): OperatorStateToolsInput {
  return {
    pool: {} as OperatorStateToolsInput['pool'],
    crmCfg: {} as OperatorStateToolsInput['crmCfg'],
    ids: IDS,
    idioma: 'pt-BR',
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    evidence: EVIDENCE,
    agentConfig: {
      operatorEnabled: true,
      operatorToolIds: ['crm_get_lead', 'crm_move_lead_stage'],
      operationMode: 'automatic',
      pipelineIds: [PIPELINE],
      ...extra,
    } as PublishedAgentConfig,
  };
}

async function execute(setup = input(), rawInput: unknown = UPDATE) {
  const tool = buildOperatorStateTools(setup).tools.update_lead_state!;
  return tool.execute!(rawInput, {} as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue(undefined);
  mocks.handoff.mockResolvedValue(false);
  mocks.update.mockResolvedValue({
    ok: true,
    state: { stage: 'qualifying' },
    transition: null,
    message: 'estado atualizado (estágio permanece "qualifying").',
  });
});

describe('estado canônico entregue ao Operador', () => {
  it('a capacidade de avanço entrega a nativa e retira só a movimentação duplicada', () => {
    const result = buildOperatorStateTools(input({
      operatorToolIds: ['crm_get_lead', 'crm_move_lead_stage', 'crm_update_lead'],
    }));
    expect(result.toolIds).toEqual(['update_lead_state']);
    expect(result.tools).not.toHaveProperty('crm_move_lead_stage');
    expect(result.tools).not.toHaveProperty('send_message');
    expect(result.mcpConfig.toolIds).toEqual(['crm_get_lead', 'crm_update_lead']);
    expect(result.mcpReadOnly).toBe(false);
  });

  it('só leituras restantes recebem token MCP sem escrita', () => {
    const result = buildOperatorStateTools(input());
    expect(result.mcpConfig.toolIds).toEqual(['crm_get_lead']);
    expect(result.mcpReadOnly).toBe(true);
  });

  it.each([
    { operatorEnabled: false, operatorToolIds: ['crm_move_lead_stage'] },
    { operatorEnabled: true, operatorToolIds: ['crm_update_lead'] },
    { operatorEnabled: true, operatorToolIds: ['crm_get_lead'] },
  ])('sem capacidade entregue não injeta nativa nem retira capacidade escolhida: %j', (config) => {
    const result = buildOperatorStateTools(input(config));
    expect(result.tools).toEqual({});
    expect(result.mcpConfig.toolIds).toEqual(config.operatorToolIds);
  });

  it('pede referências no Operador sem alterar o schema do Conversador', () => {
    const schema = buildOperatorStateTools(input()).tools.update_lead_state!.inputSchema as z.ZodType;
    expect(schema.safeParse(UPDATE).success).toBe(true);
    expect(schema.safeParse({ qualification: UPDATE.qualification }).success).toBe(false);
    expect(AGENT_TOOL_DEFS.update_lead_state.inputSchema.safeParse({
      qualification: UPDATE.qualification,
    }).success).toBe(true);
  });

  it('valida a fonte e usa a operação compartilhada com identidade e escopo do job', async () => {
    const setup = input();
    const result = await execute(setup);
    expect(result).toMatchObject({ ok: true, status: 'estado_atualizado', stage: 'qualifying' });
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      setup.pool, setup.crmCfg,
      { tenantId: IDS.tenantId, leadId: IDS.leadId, jobId: IDS.jobId },
      { qualification: UPDATE.qualification },
      { pipelineIds: [PIPELINE], operationMode: 'automatic', idioma: 'pt-BR', log: setup.log },
    );
    expect(mocks.handoff).toHaveBeenCalledWith(
      setup.pool, IDS.tenantId, IDS.leadId, { conversationId: IDS.conversationId },
    );
  });

  it('não transforma recusa canônica de salto em sucesso', async () => {
    const refused = { ok: false, error: { code: 'invalid_transition', message: 'avanço inválido' } };
    mocks.update.mockResolvedValue(refused);
    const setup = input();
    setup.evidence = {
      ...EVIDENCE as Extract<OperatorEvidence, { ok: true }>,
      stages: [{ name: 'Ganho', description: 'Conclusão confirmada', agent_stage_hint: 'won', is_won: true, is_lost: false }],
    };
    expect(await execute(setup, { ...UPDATE, stage: 'won' })).toEqual(refused);
  });
});

describe('a nova escrita não atravessa a fonte nem o humano', () => {
  it.each([
    { ...UPDATE, evidence: [] },
    { ...UPDATE, evidence: [{ message_id: MESSAGE, quote: 'Já comprei e paguei.' }] },
    { ...UPDATE, evidence: [{ message_id: IDS.jobId, quote: 'Quero só o Livro.' }] },
  ])('recusa referência ausente ou inventada sem chamar o executor: %j', async (rawInput) => {
    expect(await execute(input(), rawInput)).toMatchObject({
      ok: false, error: { code: 'invalid_evidence' },
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('fonte indisponível não pode ser compensada pela declaração do outro modelo', async () => {
    const setup = input();
    setup.evidence = { ok: false, reason: 'source_checkpoint_unavailable' };
    expect(await execute(setup)).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('o preço dito pela empresa não autoriza preencher qualificação do cliente', async () => {
    const setup = input();
    setup.evidence = {
      ...EVIDENCE as Extract<OperatorEvidence, { ok: true }>,
      messages: [{ id: MESSAGE, direction: 'outbound', author: 'Agente', source: 'text',
        text: 'O valor é 119,90.', sentAt: '2026-11-29T16:48:29.000Z' }],
    };
    expect(await execute(setup, {
      qualification: { budget: '119,90' },
      evidence: [{ message_id: MESSAGE, quote: 'O valor é 119,90.' }],
    })).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('Assumir depois de montar a mão é relido antes da escrita', async () => {
    const setup = input();
    const built = buildOperatorStateTools(setup);
    mocks.handoff.mockResolvedValue(true);
    expect(await built.tools.update_lead_state!.execute!(UPDATE, {} as never)).toMatchObject({
      ok: false, error: { code: 'handoff_humano' },
    });
    expect(mocks.guard).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('fronteira vencida impede a operação compartilhada', async () => {
    mocks.guard.mockRejectedValue(new Error('service_boundary_stale'));
    await expect(execute()).rejects.toThrow('service_boundary_stale');
    expect(mocks.update).not.toHaveBeenCalled();
  });
});


describe('resultado real e autoridade da atualização canônica', () => {
  it('leva o modo assistido à operação que escreve e espelha', async () => {
    await execute(input({ operationMode: 'assisted' }));
    expect(mocks.update.mock.calls[0]![4]).toMatchObject({ operationMode: 'assisted' });
  });

  it('guarda a recusa e o sucesso posterior separadamente, sem argumentos pessoais', async () => {
    const built = buildOperatorStateTools(input());
    await built.tools.update_lead_state!.execute!({ ...UPDATE, evidence: [] }, {} as never);
    await built.tools.update_lead_state!.execute!(UPDATE, {} as never);
    expect(built.stateExecutionResults).toEqual([
      { ok: false, code: 'invalid_evidence' }, { ok: true },
    ]);
    expect(mocks.update).toHaveBeenCalledOnce();
  });

  it('Assumir após a montagem fica registrado como recusa, sem efeito', async () => {
    const built = buildOperatorStateTools(input());
    mocks.handoff.mockResolvedValue(true);
    await built.tools.update_lead_state!.execute!(UPDATE, {} as never);
    expect(built.stateExecutionResults).toEqual([{ ok: false, code: 'handoff_humano' }]);
    expect(mocks.update).not.toHaveBeenCalled();
  });
});


describe('o retorno permite continuar apenas pelos próximos avanços autorizados', () => {
  it('depois de qualified informa negotiating quando esse próximo passo está mapeado', async () => {
    const setup = input();
    setup.evidence = {
      ...EVIDENCE as Extract<OperatorEvidence, { ok: true }>,
      stages: [{ name: 'Oferta enviada', description: 'Oferta apresentada', agent_stage_hint: 'negotiating', is_won: false, is_lost: false }],
    };
    mocks.update.mockResolvedValue({
      ok: true, state: { stage: 'qualified' }, transition: { from: 'qualifying', to: 'qualified' },
      message: 'estado atualizado',
    });
    expect(await execute(setup)).toMatchObject({
      ok: true, stage: 'qualified', valid_next_stages: ['negotiating'],
      next_stage_criteria: [{ stage: 'negotiating', name: 'Oferta enviada', criterion: 'Oferta apresentada' }],
    });
  });

  it.each(['won', 'lost'])('estágio terminal %s não sugere continuação mesmo com etapas mapeadas', async (stage) => {
    const setup = input();
    setup.evidence = {
      ...EVIDENCE as Extract<OperatorEvidence, { ok: true }>,
      stages: [
        { name: 'Apresentação', description: 'Indicou preferência', agent_stage_hint: 'qualified', is_won: false, is_lost: false },
        { name: 'Oferta enviada', description: 'Oferta apresentada', agent_stage_hint: 'negotiating', is_won: false, is_lost: false },
        { name: 'Perdido', description: 'Recusa expressa', agent_stage_hint: 'lost', is_won: false, is_lost: true },
      ],
    };
    mocks.update.mockResolvedValue({ ok: true, state: { stage }, transition: null, message: 'estado atualizado' });
    expect(await execute(setup)).toMatchObject({ ok: true, stage, valid_next_stages: [], next_stage_criteria: [] });
  });
});


describe('formatação pura dos critérios seguintes', () => {
  it('preserva o nome e o critério literais, incluindo OU e espaços, sem classificar a fonte', () => {
    const criterion = '  Cliente aceitou conhecer OU indicou preferência.\n';
    const evidence: OperatorEvidence = {
      ...EVIDENCE as Extract<OperatorEvidence, { ok: true }>,
      stages: [{
        name: 'Apresentação — opções', description: criterion,
        agent_stage_hint: 'qualified', is_won: false, is_lost: false,
      }],
    };
    expect(formatOperatorStateSuccess({ state: { stage: 'qualifying' }, message: 'corrigido' }, evidence)).toEqual({
      ok: true, status: 'estado_atualizado', stage: 'qualifying', message: 'corrigido',
      valid_next_stages: ['qualified'],
      next_stage_criteria: [{ stage: 'qualified', name: 'Apresentação — opções', criterion }],
    });
    expect(evidence.stages[0]!.description).toBe(criterion);
    expect(mocks.guard).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('limita critérios aos próximos hints autorizados e não inventa descrição ausente', () => {
    const evidence: OperatorEvidence = {
      ...EVIDENCE as Extract<OperatorEvidence, { ok: true }>,
      stages: [
        { name: 'Contato anterior', description: 'Anterior', agent_stage_hint: 'contacted', is_won: false, is_lost: false },
        { name: 'Oferta futura', description: 'Pularia etapa', agent_stage_hint: 'negotiating', is_won: false, is_lost: false },
        { name: 'Perdido', description: null, agent_stage_hint: 'lost', is_won: false, is_lost: true },
        { name: 'Sem mapeamento', description: 'Não delegado', agent_stage_hint: null, is_won: false, is_lost: false },
      ],
    };
    expect(formatOperatorStateSuccess({ state: { stage: 'qualifying' }, message: 'corrigido' }, evidence)).toMatchObject({
      valid_next_stages: ['lost'],
      next_stage_criteria: [{ stage: 'lost', name: 'Perdido', criterion: null }],
    });
  });

  it('sem fonte autorizada não oferece etapas nem critérios', () => {
    expect(formatOperatorStateSuccess(
      { state: { stage: 'qualifying' }, message: 'corrigido' },
      { ok: false, reason: 'source_checkpoint_unavailable' },
    )).toMatchObject({ valid_next_stages: [], next_stage_criteria: [] });
  });
});


describe('null de qualificação pertence somente ao contrato do Operador', () => {
  it('o schema específico anuncia null, mas sem adaptação o core continua recusando', async () => {
    const qualification = { budget: null, authority: null, need: null, timeline: null };
    const schema = buildOperatorStateTools(input()).tools.update_lead_state!.inputSchema as z.ZodType;
    expect(schema.safeParse({ qualification, evidence: UPDATE.evidence }).success).toBe(true);
    // O schema SDK legado é largo; a recusa do Conversador continua no executor canônico.
    expect(AGENT_TOOL_DEFS.update_lead_state.inputSchema.safeParse({ qualification })).toMatchObject({
      success: true, data: { qualification },
    });
    const query = vi.fn();
    expect(await applyLeadStateUpdate({ query }, IDS, { qualification })).toMatchObject({
      ok: false, error: { code: 'invalid_payload' },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('budget:null vira limpeza explícita antes do executor canônico, sem alterar o argumento original', async () => {
    const qualification = Object.freeze({ budget: null, need: 'Prefere apenas Livro' });
    const rawInput = Object.freeze({ qualification, evidence: UPDATE.evidence });
    expect(await execute(input(), rawInput)).toMatchObject({ ok: true });
    expect(mocks.update.mock.calls[0]![3]).toEqual({ qualification: { budget: '', need: 'Prefere apenas Livro' } });
    expect(rawInput.qualification.budget).toBeNull();
  });

  it('a preparação comum traduz somente os quatro null conhecidos e preserva next_action:null', () => {
    expect(prepareOperatorStateUpdate({
      qualification: { budget: null, authority: null, need: null, timeline: null },
      next_action: null, reason: 'Correção documentada', evidence: UPDATE.evidence,
    }, EVIDENCE)).toEqual({
      ok: true,
      payload: {
        qualification: { budget: '', authority: '', need: '', timeline: '' },
        next_action: null, reason: 'Correção documentada',
      },
    });
  });

  it('omissão preserva o campo: não acrescenta budget nem qualification', () => {
    expect(prepareOperatorStateUpdate({
      qualification: { need: 'Só Livro' }, evidence: UPDATE.evidence,
    }, EVIDENCE)).toEqual({ ok: true, payload: { qualification: { need: 'Só Livro' } } });
    expect(prepareOperatorStateUpdate({
      next_action: null, evidence: UPDATE.evidence,
    }, EVIDENCE)).toEqual({ ok: true, payload: { next_action: null } });
  });

  it('strings são preservadas literalmente, inclusive string vazia e espaços', () => {
    const qualification = { budget: '', authority: '  Cliente decide  ', need: 'Só Livro', timeline: 'Ainda não declarou prazo' };
    expect(prepareOperatorStateUpdate({ qualification, evidence: UPDATE.evidence }, EVIDENCE)).toEqual({
      ok: true, payload: { qualification },
    });
  });

  it.each([
    { qualification: null }, { qualification: [] }, { qualification: 'limpar' }, { qualification: 42 },
    { qualification: { budget: 42 } }, { qualification: { budget: false } },
    { qualification: { need: {} } }, { qualification: { timeline: [] } },
  ])('não adapta qualification ou campo de tipo inválido: %j', async ({ qualification }) => {
    const rawInput = { qualification, evidence: UPDATE.evidence };
    const schema = buildOperatorStateTools(input()).tools.update_lead_state!.inputSchema as z.ZodType;
    expect(schema.safeParse(rawInput).success).toBe(false);
    const checked = prepareOperatorStateUpdate(rawInput, EVIDENCE);
    expect(checked).toEqual({ ok: true, payload: { qualification } });
    if (!checked.ok) throw new Error('A procedência é válida nesta fixture.');
    const query = vi.fn();
    expect(await applyLeadStateUpdate({ query }, IDS, checked.payload)).toMatchObject({
      ok: false, error: { code: 'invalid_payload' },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    { qualification: { budget: null, desconhecido: null } },
    { qualification: { budget: null }, desconhecido: null },
  ])('campos extras continuam presentes e são recusados pelo core: %j', async (extra) => {
    const rawInput = { ...extra, evidence: UPDATE.evidence };
    const schema = buildOperatorStateTools(input()).tools.update_lead_state!.inputSchema as z.ZodType;
    expect(schema.safeParse(rawInput)).toEqual({ success: true, data: rawInput });
    const checked = prepareOperatorStateUpdate(rawInput, EVIDENCE);
    expect(checked).toEqual({
      ok: true,
      payload: { ...extra, qualification: { ...extra.qualification, budget: '' } },
    });
    if (!checked.ok) throw new Error('A procedência é válida nesta fixture.');
    const query = vi.fn();
    expect(await applyLeadStateUpdate({ query }, IDS, checked.payload)).toMatchObject({
      ok: false, error: { code: 'invalid_payload' },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['__proto__', 'constructor', 'prototype'])('chave perigosa %s não desaparece nem chega à escrita', async (field) => {
    const qualification = JSON.parse('{"budget":null,"' + field + '":{"polluted":true}}') as unknown;
    const rawInput = { qualification, evidence: UPDATE.evidence };
    expect(prepareOperatorStateUpdate(rawInput, EVIDENCE)).toMatchObject({
      ok: false, error: { code: 'invalid_payload' },
    });
    expect(await execute(input(), rawInput)).toMatchObject({
      ok: false, error: { code: 'invalid_payload' },
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.guard).not.toHaveBeenCalled();
  });

  it('limpar budget continua exigindo uma referência inbound', async () => {
    const setup = input();
    setup.evidence = {
      ...EVIDENCE as Extract<OperatorEvidence, { ok: true }>,
      messages: [{ id: MESSAGE, direction: 'outbound', author: 'IA', source: 'text',
        text: 'O valor é 119,90.', sentAt: '2026-11-29T16:48:29.000Z' }],
    };
    expect(await execute(setup, {
      qualification: { budget: null },
      evidence: [{ message_id: MESSAGE, quote: 'O valor é 119,90.' }],
    })).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('a limpeza também é recusada sem evidência', async () => {
    expect(await execute(input(), { qualification: { budget: null } })).toMatchObject({
      ok: false, error: { code: 'invalid_evidence' },
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});

describe('contrato comercial da etapa e da ação', () => {
  it('publica somente etapas mapeadas e apresenta a regra comercial junto ao argumento stage', () => {
    if (!EVIDENCE.ok) throw new Error('fonte do teste indisponível');
    const fonte: OperatorEvidence = { ...EVIDENCE, stages: [
      { name: 'Oferta entregue', agent_stage_hint: 'negotiating', description: 'A equipe enviou o preço.', is_won: false, is_lost: false },
      { name: 'Sem mapeamento', agent_stage_hint: null, description: 'Critério alheio', is_won: false, is_lost: false },
    ] };
    const setup = input();
    setup.evidence = fonte;
    const schema = buildOperatorStateTools(setup).tools.update_lead_state!.inputSchema as typeof AGENT_TOOL_DEFS.update_lead_state.inputSchema;
    expect(schema.shape.stage.description).toContain('Oferta entregue');
    expect(schema.shape.stage.description).toContain('A equipe enviou o preço.');
    expect(schema.shape.stage.description).not.toContain('Critério alheio');
    expect(schema.safeParse({ ...UPDATE, stage: 'won' }).success).toBe(false);
    expect(schema.safeParse({ ...UPDATE, stage: 'negotiating' }).success).toBe(true);
  });

  it('rejeita uma espera inventada mesmo quando a chamada cita uma mensagem de verdade', async () => {
    expect(await execute(input(), { ...UPDATE, next_action: 'Aguardar confirmação do pagamento' }))
      .toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('devolve os valores efetivos depois do merge para o modelo conferir os campos omitidos', () => {
    const state = { stage: 'qualified' as const, qualification: { budget: 'Produto Azul' }, next_action: null };
    expect(formatOperatorStateSuccess({ state, message: 'atualizado' }, EVIDENCE)).toMatchObject(state);
  });

  it('um compromisso citado entra na operação, inclusive por transcrição', async () => {
    const text = 'Pode me ligar amanhã às dez.';
    const setup = input();
    if (!setup.evidence.ok) throw new Error('fonte do teste indisponível');
    setup.evidence = { ...setup.evidence, messages: [{ ...setup.evidence.messages[0]!, text, source: 'audio_transcript' }] };
    expect(await execute(setup, { next_action: text, evidence: [{ message_id: MESSAGE, quote: text }] }))
      .toMatchObject({ ok: true });
    expect(mocks.update.mock.calls[0]![3]).toEqual({ next_action: text });
  });
});
