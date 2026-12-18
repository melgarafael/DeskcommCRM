/**
 * O `operator_turn` roda com agente em modo assistido (recorte do #3915, de @felipehenriquess).
 *
 * Antes: o handler saía em silêncio quando o agente estava em modo assistido, e no
 * assistido ninguém movia etapa, campo, tag ou nota.
 *
 * Handoff humano NÃO entra neste recorte: o Operador continua barrado ali (controle abaixo).
 *
 * O que NÃO mudou (e tem controle aqui): agente PAUSADO continua barrando, papel
 * DESLIGADO continua sem rodar, e o Operador só recebe as ferramentas dele
 * (`operator_tool_ids`) — sem `send_message`, então nunca fala com o lead.
 *
 * E no assistido a lista dele perde, em código, toda ferramenta que faz algo sair
 * (`saiSemAprovacao`, em entrega-de-capacidade.ts), mesmo marcada na tela.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishedAgentConfig } from '@/lib/agent-engine/agent/agent-config';

const mocks = vi.hoisted(() => ({
  handoff: vi.fn(), byId: vi.fn(), mcp: vi.fn(), model: vi.fn(), cleanup: vi.fn(), operation: vi.fn(),
  evidence: vi.fn(), nativeUpdate: vi.fn(),
}));
vi.mock('@/lib/agent-engine/agent/human-handoff', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), isLeadInHandoff: mocks.handoff,
}));
vi.mock('@/lib/agent-engine/agent/agent-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), loadPublishedAgentConfigById: mocks.byId,
}));
vi.mock('@/lib/agent-engine/edge/crm/mcp-tools', () => ({ buildMcpTurnTools: mocks.mcp }));
vi.mock('@/lib/agent-engine/agent/operator-evidence', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), loadOperatorEvidence: mocks.evidence,
}));
vi.mock('@/lib/agent-engine/agent/lead-state-operation', () => ({
  applyLeadStateUpdateAndMirror: mocks.nativeUpdate,
}));
vi.mock('@/lib/agent-engine/edge/llm/run-model-call', () => ({ runModelCall: mocks.model }));
vi.mock('@/lib/agent-engine/agent/fuso-da-org', () => ({ fusoDaOrganizacao: vi.fn(async () => 'UTC') }));
vi.mock('@/lib/atendimento/fronteira-server', () => ({
  currentExecutionBoundary: () => undefined, setExecutionAgentOperation: mocks.operation, guardServiceEffect: vi.fn(),
}));

import { apuraDonoDaPromessa, createOperatorTurnHandler } from '@/lib/agent-engine/agent/operator-turn';
import type { InboundTurnDeps } from '@/lib/agent-engine/agent/inbound-turn';

const ids = {
  org: '22000000-0000-4000-8000-000000000001', contact: '22000000-0000-4000-8000-000000000002',
  conversation: '22000000-0000-4000-8000-000000000003', origin: '22000000-0000-4000-8000-000000000004',
  job: '22000000-0000-4000-8000-000000000005', agent: '22000000-0000-4000-8000-000000000006',
};
const job = {
  id: ids.job, organization_id: ids.org, contact_id: ids.contact, kind: 'operator_turn',
  payload: { conversation_id: ids.conversation, origin_job_id: ids.origin, agent_id: ids.agent, trigger: 'assistido' },
};
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const deps = { log, llmCfg: {}, crmCfg: {}, knobs: {} } as unknown as InboundTurnDeps;

const FERRAMENTAS = ['crm_move_lead_stage', 'crm_update_lead', 'crm_manage_tags', 'crm_list_stages'];
const FERRAMENTAS_MCP = FERRAMENTAS.filter((id) => id !== 'crm_move_lead_stage');

/**
 * Configuração ADVERSA: a lista do Operador é configurável, e nada impede alguém de
 * marcar nela ferramenta que faz algo SAIR. No assistido nenhuma pode chegar à mão.
 */
const REMOTA_DE_LEITURA = 'mcp_externo:leitura:buscar_pedido';
const DE_SAIDA = [
  'crm_start_conversation_and_send',
  'crm_send_whatsapp_message',
  'crm_schedule_followup',
  'crm_enroll_followup_flow',
  'crm_book_appointment',
  'crm_find_and_book_appointment',
  'crm_reschedule_appointment',
  'crm_confirm_appointment',
  'mcp_externo:escrita:cancelar_pedido',
  'mcp_externo:22000000-0000-4000-8000-0000000000aa:escrita:enviar_email',
];
const agente = (extra: Partial<PublishedAgentConfig> = {}): PublishedAgentConfig =>
  ({
    agentId: ids.agent, versionId: 'v1', operationRevision: null, operationMode: 'assisted', pausedAt: null,
    operatorEnabled: true, operatorToolIds: FERRAMENTAS, operatorModel: null, model: 'm', maxSteps: 4,
    provider: 'openai', credentialId: 'cred-1', ...extra,
  }) as unknown as PublishedAgentConfig;

/** pool de mentira: nenhuma linha em lugar nenhum (sem checkpoint, sem card), e guarda o que foi escrito. */
const pool = () => ({ query: vi.fn(async () => ({ rows: [] })) });
const rodar = (p: ReturnType<typeof pool>) =>
  createOperatorTurnHandler(deps)(job as never, p as never, { workerId: 'worker' });

/** o `desfecho` que foi para o event_log neste turno. */
function desfechoGravado(p: ReturnType<typeof pool>): Record<string, unknown> | undefined {
  const chamada = (p.query.mock.calls as unknown as Array<[string, unknown[]?]>).find(([sql]) =>
    sql.includes("'agent.operator_turn'"),
  );
  const json = chamada?.[1]?.[2];
  return typeof json === 'string' ? (JSON.parse(json) as Record<string, unknown>) : undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.handoff.mockResolvedValue(false);
  mocks.byId.mockResolvedValue(agente());
  mocks.cleanup.mockResolvedValue(undefined);
  mocks.evidence.mockResolvedValue({ ok: false, reason: 'source_checkpoint_unavailable' });
  mocks.nativeUpdate.mockResolvedValue({ ok: true, state: { stage: 'qualifying' }, transition: null, message: 'estado atualizado' });
  mocks.mcp.mockResolvedValue({ tools: {}, toolIds: FERRAMENTAS, cleanup: mocks.cleanup });
  mocks.model.mockResolvedValue({ result: { steps: [{ toolCalls: [{ toolName: 'crm_update_lead' }] }] } });
});

describe('agente em modo assistido', () => {
  it('o Operador RODA (antes: `operationMode === "assisted"` dava return)', async () => {
    const p = pool();
    await rodar(p);
    expect(mocks.model).toHaveBeenCalledOnce();
    expect(desfechoGravado(p)).toMatchObject({ desfecho: 'agiu' });
    expect(mocks.cleanup).toHaveBeenCalledOnce();
  });

  it('entrega o estado pela nativa e preserva as outras capacidades do Operador', async () => {
    await rodar(pool());

    const mao = mocks.mcp.mock.calls[0]![2] as { toolIds: string[] };
    expect(mao.toolIds).toEqual(FERRAMENTAS_MCP);
    const call = mocks.model.mock.calls[0]![2] as { tools: Record<string, unknown> };
    expect(call.tools).toHaveProperty('update_lead_state');
    expect(call.tools).not.toHaveProperty('crm_move_lead_stage');
    expect(call.tools).not.toHaveProperty('send_message');
  });

  it('com ferramentas de SAÍDA marcadas na lista dele, a mão chega SEM elas', async () => {
    mocks.byId.mockResolvedValue(
      agente({ operatorToolIds: [...FERRAMENTAS, ...DE_SAIDA, REMOTA_DE_LEITURA] }),
    );
    await rodar(pool());

    const mao = mocks.mcp.mock.calls[0]![2] as { toolIds: string[] };
    expect(mao.toolIds).toEqual([...FERRAMENTAS_MCP, REMOTA_DE_LEITURA]);
  });

  it('a remota marcada leitura só entra se MONTAR como leitura (remotasSoLeitura)', async () => {
    await rodar(pool());

    expect(mocks.mcp.mock.calls[0]![4]).toMatchObject({ remotasSoLeitura: true });
  });
});

describe('controles — o que continua barrando', () => {
  it('agente PAUSADO continua sem rodar o Operador', async () => {
    mocks.byId.mockResolvedValue(agente({ pausedAt: new Date('2026-11-01T00:00:00Z') as never }));
    const p = pool();
    await rodar(p);
    expect(mocks.model).not.toHaveBeenCalled();
    expect(mocks.mcp).not.toHaveBeenCalled();
  });

  it('papel do Operador desligado continua sem chamar modelo', async () => {
    mocks.byId.mockResolvedValue(agente({ operatorEnabled: false }));
    const p = pool();
    await rodar(p);
    expect(mocks.model).not.toHaveBeenCalled();
    expect(desfechoGravado(p)).toMatchObject({ desfecho: 'pulado', porque: 'papel_desligado' });
  });

  it('lead em handoff humano: o Operador continua SEM rodar (fora deste recorte)', async () => {
    mocks.handoff.mockResolvedValue(true);
    const p = pool();
    await rodar(p);
    expect(mocks.model).not.toHaveBeenCalled();
    expect(desfechoGravado(p)).toMatchObject({ desfecho: 'pulado', porque: 'handoff_humano' });
  });

  it('agente AUTOMÁTICO com a mesma lista: as ferramentas de saída continuam na mão', async () => {
    mocks.byId.mockResolvedValue(
      agente({ operationMode: 'automatic', operatorToolIds: [...FERRAMENTAS, ...DE_SAIDA] }),
    );
    await rodar(pool());

    const mao = mocks.mcp.mock.calls[0]![2] as { toolIds: string[] };
    expect(mao.toolIds).toEqual([...FERRAMENTAS_MCP, ...DE_SAIDA]);
    expect(mocks.mcp.mock.calls[0]![4]).toMatchObject({ remotasSoLeitura: false });
  });

  it('lead sem handoff e agente automático: roda como sempre (controle positivo)', async () => {
    mocks.byId.mockResolvedValue(agente({ operationMode: 'autonomous' as never }));
    await rodar(pool());
    expect(mocks.model).toHaveBeenCalledOnce();
  });
});


describe('capacidade canônica sem ponte MCP', () => {
  it('só a capacidade de avanço já chama o modelo com a nativa e os limites publicados', async () => {
    mocks.byId.mockResolvedValue(agente({
      operatorToolIds: ['crm_move_lead_stage'], model: 'modelo-de-teste', maxSteps: 3,
      pipelineIds: [], historyMessageWindow: 20, historyTokenWindow: 5000,
    }));
    await rodar(pool());
    expect(mocks.mcp).not.toHaveBeenCalled();
    expect(mocks.cleanup).not.toHaveBeenCalled();
    expect(mocks.model).toHaveBeenCalledOnce();
    const call = mocks.model.mock.calls[0]![2] as {
      model: string; maxSteps: number; tools: Record<string, unknown>;
      messages: Array<{ content: string }>;
    };
    expect(call.model).toBe('modelo-de-teste');
    expect(call.maxSteps).toBe(3);
    expect(Object.keys(call.tools)).toEqual(['update_lead_state']);
    expect(call.messages[0]!.content).toContain('Estado canônico já registrado');
    expect(call.messages[0]!.content).toContain('"stage":"new"');
  });
});


const MENSAGEM = '22000000-0000-4000-8000-000000000011';
const ATUALIZACAO = {
  qualification: { need: 'Prefere somente a opção A' },
  evidence: [{ message_id: MENSAGEM, quote: 'Quero somente a opção A.' }],
};
const FONTE = {
  ok: true, checkpointId: '22000000-0000-4000-8000-000000000012', stages: [],
  messages: [{ id: MENSAGEM, direction: 'inbound', author: 'Cliente', source: 'text',
    text: 'Quero somente a opção A.', sentAt: '2026-11-29T16:00:00.000Z' }],
};

function modeloChamandoNativa(inputs: unknown[]) {
  mocks.model.mockImplementation(async (_pool: unknown, _cfg: unknown, call: {
    tools: Record<string, { execute: (raw: unknown, options: unknown) => Promise<unknown> }>;
  }) => {
    for (const raw of inputs) await call.tools.update_lead_state!.execute(raw, {});
    return { result: { steps: inputs.map(() => ({ toolCalls: [{ toolName: 'update_lead_state' }] })) } };
  });
}

describe('a fonte e o resultado pertencem à capacidade que foi entregue', () => {
  it('sem capacidades não consulta a nova fonte nem o estado e não chama modelo', async () => {
    mocks.byId.mockResolvedValue(agente({ operatorToolIds: [] }));
    const p = pool();
    await rodar(p);
    expect(mocks.evidence).not.toHaveBeenCalled();
    expect(mocks.mcp).not.toHaveBeenCalled();
    expect(mocks.model).not.toHaveBeenCalled();
    const consultas = p.query.mock.calls as unknown as Array<[string]>;
    expect(consultas.some(([sql]) => sql.includes('select * from lead_state'))).toBe(false);
    expect(desfechoGravado(p)).toBeDefined();
  });

  it('só outras capacidades mantém o briefing anterior sem instruir ferramenta ausente', async () => {
    mocks.byId.mockResolvedValue(agente({ operatorToolIds: ['crm_update_lead'] }));
    await rodar(pool());
    expect(mocks.evidence).not.toHaveBeenCalled();
    const call = mocks.model.mock.calls[0]![2] as { messages: Array<{ content: string }> };
    expect(call.messages[0]!.content).not.toContain('update_lead_state');
    expect(call.messages[0]!.content).not.toContain('Estado canônico já registrado');
  });

  it('fonte indisponível não conta a tentativa recusada como ação nem dono da promessa', async () => {
    mocks.byId.mockResolvedValue(agente({ operatorToolIds: ['crm_move_lead_stage'] }));
    modeloChamandoNativa([ATUALIZACAO]);
    const p = pool();
    await rodar(p);
    const result = desfechoGravado(p)!;
    expect(result).toMatchObject({
      desfecho: 'pulado', porque: 'estado_recusado', ferramentas_chamadas: [],
      codigos_da_recusa: expect.arrayContaining(['invalid_evidence', 'source_checkpoint_unavailable']),
    });
    expect(mocks.nativeUpdate).not.toHaveBeenCalled();
    expect(apuraDonoDaPromessa({
      ferramentasChamadas: result.ferramentas_chamadas as string[],
      temRetornoVivo: false, operadorRodou: true, operadorTemFerramentas: true,
    })).toEqual({ assumida: false, porque: 'operador_nao_agiu' });
  });

  it('fonte ausente é recusa registrada mesmo se o modelo não tentar ferramenta', async () => {
    mocks.byId.mockResolvedValue(agente({ operatorToolIds: ['crm_move_lead_stage'] }));
    mocks.model.mockResolvedValue({ result: { steps: [] } });
    const p = pool();
    await rodar(p);
    expect(desfechoGravado(p)).toMatchObject({
      desfecho: 'pulado', porque: 'estado_recusado', ferramentas_chamadas: [],
    });
  });

  it('Assumir depois da montagem não vira ação cumprida nem alerta redundante', async () => {
    mocks.byId.mockResolvedValue(agente({ operatorToolIds: ['crm_move_lead_stage'] }));
    mocks.evidence.mockResolvedValue(FONTE);
    mocks.handoff.mockResolvedValueOnce(false).mockResolvedValue(true);
    modeloChamandoNativa([ATUALIZACAO]);
    const p = pool();
    await rodar(p);
    expect(desfechoGravado(p)).toMatchObject({
      desfecho: 'pulado', porque: 'handoff_humano', ferramentas_chamadas: [],
      promessa_assumida_por: null,
    });
    expect(mocks.nativeUpdate).not.toHaveBeenCalled();
  });

  it('uma correção posterior bem-sucedida conta só a execução confirmada', async () => {
    mocks.byId.mockResolvedValue(agente({ operatorToolIds: ['crm_move_lead_stage'] }));
    mocks.evidence.mockResolvedValue(FONTE);
    modeloChamandoNativa([{ ...ATUALIZACAO, evidence: [] }, ATUALIZACAO]);
    const p = pool();
    await rodar(p);
    expect(desfechoGravado(p)).toMatchObject({
      desfecho: 'agiu', ferramentas_chamadas: ['update_lead_state'],
    });
    expect(mocks.nativeUpdate).toHaveBeenCalledOnce();
  });
});
