/**
 * O golden set do estágio mede `pedidoDoEstagio`. Só vale se for o que a produção
 * manda: aqui o `classifyStage` roda de verdade e o que chega ao `runModelCall` é
 * comparado com a mensagem escrita por extenso.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const seam = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('../edge/llm/run-model-call', () => ({ runModelCall: seam.call, LlmBudgetExceededError: class extends Error {} }));

import type { LeadContext } from '../edge/crm/get-lead-context';
import { classifyStage, pedidoDoEstagio, STAGE_CLASSIFIER_INSTRUCTION } from './stage-classifier';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const contexto = (extra: Partial<LeadContext> = {}): LeadContext => ({
  lead_id: 'c-1',
  contact: { name: null, phone: null, email: null, tags: [], is_blocked: false },
  conversation_id: null,
  last_human_decision: null,
  messages: [
    { direction: 'outbound', body: 'O plano sai R$ 300 por mês.', sent_at: '2026-11-04T10:00:00-03:00' },
    { direction: 'inbound', body: 'Faz em 3x?', sent_at: '2026-11-04T10:01:00-03:00' },
  ],
  ...extra,
});

beforeEach(() => {
  seam.call.mockReset();
  seam.call.mockResolvedValue({ result: { text: 'negotiating' } });
});

describe('o pedido do estágio é o que a produção manda', () => {
  it.each([
    ['sem resumo nem proposta', contexto(), null, ''],
    [
      'com resumo e proposta recusada',
      contexto({ last_proposal: { status: 'recusada', total_cents: 1, decision_reason: 'caro', numero: 1, ano: 2026 } }),
      'Cliente quer o plano anual.',
      '\n\n## Resumo do que veio antes\nCliente quer o plano anual.\n\n## Última proposta\nrecusada (motivo: caro)',
    ],
  ] as const)('%s', async (_nome, context, resumo, meio) => {
    const sugestao = await classifyStage(
      {} as never,
      {} as never,
      { tenantId: 'org-a', leadId: 'l-1' },
      { context, currentStage: 'qualified', resumo, model: 'm' },
      { log: log as never },
    );

    expect(sugestao).toBe('negotiating');
    const enviado = seam.call.mock.calls[0]![2];
    expect(enviado.messages).toEqual([
      {
        role: 'user',
        content:
          `## Estágio atual do funil (registro)\nqualified${meio}\n\n` +
          '## Conversa recente (da mais antiga para a mais nova)\n' +
          'loja: O plano sai R$ 300 por mês.\ncliente: Faz em 3x?\n\n' +
          STAGE_CLASSIFIER_INSTRUCTION,
      },
    ]);
    expect(enviado).toEqual({
      tenantId: 'org-a',
      leadId: 'l-1',
      agentId: null,
      previewRunId: null,
      purpose: 'stage_classifier',
      model: 'm',
      ...pedidoDoEstagio(context, 'qualified', resumo),
    });
    expect(enviado.reasoning).toBe('none');
  });
});
