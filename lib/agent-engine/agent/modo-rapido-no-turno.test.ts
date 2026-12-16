/**
 * MODO RÁPIDO DA CONEXÃO NO TURNO (`modo-rapido.ts`).
 *
 * O turno segue o caminho de produção até a chamada de modelo do agente, que é
 * substituída por um dublê que registra o pedido e interrompe o turno. Prova:
 *  - chave ausente / com forma errada → o pedido ao modelo sai como sempre (sem
 *    `reasoning`, descrição do `send_message` intacta);
 *  - chave `true` → `reasoning: 'none'` no `agent_turn` e a frase extra no envio;
 *  - quem já leu a chave (o handler) não faz o turno ler de novo;
 *  - follow-up não lê a chave.
 *
 * Harness: o de `intervalo-entre-respostas-no-turno.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as SeamDoModelo from '@/lib/agent-engine/edge/llm/run-model-call';

const seam = vi.hoisted(() => ({ pedidos: [] as Array<Record<string, unknown>> }));

vi.mock('@/lib/agent-engine/edge/llm/run-model-call', async (original) => ({
  ...(await original<typeof SeamDoModelo>()),
  runModelCall: vi.fn(async (_db: unknown, _cfg: unknown, pedido: Record<string, unknown>) => {
    seam.pedidos.push(pedido);
    throw new Error('dublê do modelo: turno interrompido de propósito');
  }),
}));

vi.mock('@/lib/agent-engine/agent/destino-da-intencao', () => ({
  aplicaDestinoDaIntencao: vi.fn().mockResolvedValue({ status: 'movido' }),
  funisDeProdutoDoRoteador: vi.fn().mockResolvedValue([]),
}));

import { FRASE_DO_ENVIO_NO_MODO_RAPIDO } from '@/lib/agent-engine/agent/modo-rapido';
import { runAgentTurn } from '@/lib/agent-engine/agent/inbound-turn';

const ORG = '11111111-1111-4111-8111-111111111111';
const CONTATO = '22222222-2222-4222-8222-222222222222';
const CONVERSA = '33333333-3333-4333-8333-333333333333';
const CANAL = '44444444-4444-4444-8444-444444444444';
const JOB = '55555555-5555-4555-8555-555555555555';
const MENSAGEM = '66666666-6666-4666-8666-666666666666';

/** Terça 15h BRT — dentro da janela anti-ban. */
const AGORA = new Date('2026-10-06T18:00:00Z');

const AGENTE = {
  agentId: 'agente-1',
  versionId: 'v1',
  operationMode: 'automatic',
  pausedAt: null,
  systemPrompt: 'persona',
  toolIds: [],
  casesEnabled: false,
  historyMessageWindow: 20,
  historyTokenWindow: 1000,
  handoffKeywords: [],
  filtroDePalavraChave: null,
  janelaDeAtendimento: null,
  replyMinIntervalMs: null,
};

const DO_CLIENTE = {
  direction: 'inbound',
  type: 'text',
  body: 'qual o prazo de entrega?',
  media_url: null,
  media_storage_path: null,
  media_mime: null,
  media_derived_text: null,
  sent_at: new Date(AGORA.getTime() - 2_000),
};

const LINHA_DO_CONTATO = {
  name: 'Cliente',
  display_name: null,
  email: null,
  phone_number: '5511999999999',
  tags: [],
  is_blocked: false,
  is_personal: false,
  source: 'whatsapp',
  consent: null,
  is_anonymized: false,
};

const jobDoTurno = (kind: string) => ({
  id: JOB,
  organization_id: ORG,
  contact_id: CONTATO,
  kind,
  payload: { inbound_message_id: MENSAGEM },
  attempts: 1,
  claimed_by: 'w',
  claimed_at: AGORA,
  created_at: new Date(AGORA.getTime() - 60_000),
});

const ehLeituraDoModoRapido = (sql: string) => sql.includes("metadata->'modo_rapido'");

function bancoFingido(valorDaChave: unknown) {
  const consultas: Array<{ sql: string; params: unknown[] }> = [];
  const pool = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      consultas.push({ sql, params: params ?? [] });
      if (ehLeituraDoModoRapido(sql)) return { rows: [{ modo_rapido: valorDaChave }] };
      if (/from contacts where organization_id = \$1 and id = \$2/.test(sql)) {
        return { rows: [LINHA_DO_CONTATO] };
      }
      if (sql.includes('from messages') && /and id = \$3/.test(sql)) return { rows: [DO_CLIENTE] };
      if (sql.includes('from messages') && sql.includes('media_mime')) return { rows: [DO_CLIENTE] };
      if (sql.includes('playbook_pointers')) {
        return { rows: [{ layer: 'platform', version_id: 'v1', content: 'plataforma' }] };
      }
      return { rows: [] };
    }),
  };
  return { pool, consultas };
}

async function turno(
  banco: ReturnType<typeof bancoFingido>,
  extra: { modoRapido?: boolean; kind?: string } = {},
): Promise<void> {
  try {
    await runAgentTurn(
      {
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
        llmCfg: {},
        crmCfg: {},
        knobs: { maxSteps: 1 },
        clock: () => AGORA,
      } as never,
      jobDoTurno(extra.kind ?? 'inbound_turn') as never,
      banco.pool as never,
      { workerId: 'w' },
      {
        resolvedAgent: {
          config: AGENTE,
          routerId: null,
          intentName: null,
          confidence: null,
          outcome: 'default',
        },
        ...(extra.modoRapido !== undefined ? { modoRapido: extra.modoRapido } : {}),
        channelSessionId: CANAL,
        conversationId: CONVERSA,
        inboundMessageId: MENSAGEM,
        buildOpening: () => '',
      } as never,
    );
  } catch {
    // O dublê interrompe o turno de propósito; o que importa é o pedido gravado.
  }
}

const pedidoDoAgente = () => seam.pedidos.find((p) => p.purpose === 'agent_turn');
const descricaoDoEnvio = (pedido: Record<string, unknown> | undefined) =>
  ((pedido?.tools as Record<string, { description?: string }> | undefined)?.send_message?.description) ?? '';

beforeEach(() => {
  seam.pedidos.length = 0;
  vi.clearAllMocks();
});

describe('modo rápido da conexão — no turno do agente', () => {
  it('chave true: agent_turn pede reasoning none e o send_message ganha a frase das chamadas em paralelo', async () => {
    const banco = bancoFingido(true);
    await turno(banco);

    const pedido = pedidoDoAgente();
    expect(pedido, 'o turno não chegou ao modelo').toBeDefined();
    expect(pedido).toMatchObject({ reasoning: 'none' });
    expect(descricaoDoEnvio(pedido).endsWith(FRASE_DO_ENVIO_NO_MODO_RAPIDO)).toBe(true);

    // Uma leitura só, da conexão do turno, filtrando a organização.
    const leituras = banco.consultas.filter((c) => ehLeituraDoModoRapido(c.sql));
    expect(leituras).toHaveLength(1);
    expect(leituras[0]?.params).toEqual([ORG, CANAL]);
  });

  it.each([
    ['ausente', null],
    ['string "true"', 'true'],
    ['número 1', 1],
    ['false', false],
  ])('chave %s: o pedido ao modelo sai como sempre', async (_nome, valor) => {
    await turno(bancoFingido(valor));

    const pedido = pedidoDoAgente();
    expect(pedido, 'o turno não chegou ao modelo').toBeDefined();
    expect('reasoning' in (pedido ?? {})).toBe(false);
    expect(descricaoDoEnvio(pedido)).not.toContain(FRASE_DO_ENVIO_NO_MODO_RAPIDO);
    expect(descricaoDoEnvio(pedido).length).toBeGreaterThan(0);
  });

  it('quem chama já leu a chave (o handler): o turno usa o valor e não lê de novo', async () => {
    const banco = bancoFingido(false);
    await turno(banco, { modoRapido: true });

    expect(pedidoDoAgente()).toMatchObject({ reasoning: 'none' });
    expect(banco.consultas.some((c) => ehLeituraDoModoRapido(c.sql))).toBe(false);
  });

  it('follow-up: a chave nem é lida e nenhum pedido leva reasoning', async () => {
    const banco = bancoFingido(true);
    await turno(banco, { kind: 'followup_turn' });

    expect(banco.consultas.some((c) => ehLeituraDoModoRapido(c.sql))).toBe(false);
    expect(seam.pedidos.some((p) => 'reasoning' in p && p.purpose !== 'stage_classifier')).toBe(false);
  });
});
