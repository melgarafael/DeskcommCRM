/**
 * O CORTE DA COTA NO TURNO DE ENTRADA.
 *
 * Mede o handler de verdade: conversa nova acima da cota do plano sai do
 * automático ANTES de escolher o agente (nenhuma chamada de modelo), com aviso ao
 * cliente, passagem com o motivo próprio e o marcador que faz a mensagem ser
 * respondida quando a IA voltar. E o que NÃO pode acontecer: calar quem está
 * dentro da cota, quem pediu para parar, ou todo mundo quando a leitura falha.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ roteador: vi.fn(), passagem: vi.fn(), aviso: vi.fn(), emHandoff: vi.fn() }));
/** O roteador é a primeira coisa depois do corte: chegar nele É seguir com a IA. */
class SeguiuComAIa extends Error {}

vi.mock('@/lib/agent-engine/agent/router-config', () => ({ loadActiveRouter: mocks.roteador }));
vi.mock('@/lib/agent-engine/agent/agent-config', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPublishedAgentConfigById: mocks.roteador,
  loadPublishedAgentConfig: mocks.roteador,
  loadConversationAgentConfig: mocks.roteador,
}));
vi.mock('@/lib/atendimento/fronteira-server', () => ({
  currentExecutionBoundary: () => undefined,
  setExecutionAgentOperation: vi.fn(),
  guardServiceEffect: vi.fn(),
}));
vi.mock('@/lib/agent-engine/agent/human-handoff', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isLeadInHandoff: mocks.emHandoff,
  performHumanHandoff: mocks.passagem,
}));
vi.mock('@/lib/agent-engine/agent/aviso-de-escalacao', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  avisarLeadLendoOContato: mocks.aviso,
}));
vi.mock('@/lib/ai/elegibilidade/consulta-pg', () => ({ decidirElegibilidadeDaConversa: vi.fn(async () => null) }));

import { createInboundTurnHandler, type InboundTurnDeps } from '@/lib/agent-engine/agent/inbound-turn';
import { esquecerMemoDosModulos } from '@/lib/instalacao/modulos';

const id = (n: number) => `99960000-0000-4000-8000-00000000000${n}`;
const job = {
  id: id(5), organization_id: id(1), contact_id: id(2), kind: 'inbound_turn',
  payload: { conversation_id: id(3), contact_id: id(2), channel_session_id: id(4), inbound_message_id: id(6), crm_event_id: id(7) },
};
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const deps = {
  log, llmCfg: {}, crmCfg: {}, knobs: {},
  clock: () => new Date('2026-12-23T15:00:00Z'),
  channel: () => ({ send: vi.fn() }),
} as unknown as InboundTurnDeps;

type Cota = { cota: number | null; dentro: boolean };
async function rodar(o: { cota: Cota | Error; ligada?: boolean; mensagem?: string }) {
  const consultas: Array<{ sql: string; params: unknown[] }> = [];
  const pool = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      consultas.push({ sql, params });
      if (sql.includes('fn_cobranca_ligada')) return { rows: [{ ligada: o.ligada ?? true }] };
      if (sql.includes('fn_cota_de_clientes')) {
        if (o.cota instanceof Error) throw o.cota;
        return { rows: [o.cota] };
      }
      if (sql.includes('from messages m')) return { rows: [{ body: o.mensagem ?? 'Hola, ¿tienen stock?' }] };
      return { rows: [] };
    }),
  };
  const seguiu = await createInboundTurnHandler(deps)(job as never, pool as never, { workerId: 'w' }).then(
    () => false,
    (e: unknown) => {
      if (e instanceof SeguiuComAIa) return true;
      throw e;
    },
  );
  return { seguiu, consultas };
}

beforeEach(() => {
  vi.clearAllMocks();
  esquecerMemoDosModulos();
  mocks.roteador.mockRejectedValue(new SeguiuComAIa());
  mocks.emHandoff.mockResolvedValue(false);
  mocks.aviso.mockResolvedValue({ avisado: true });
  mocks.passagem.mockResolvedValue(undefined);
});

describe('cota de clientes do plano no turno de entrada', () => {
  it('⭐ fora da cota: avisa o cliente, passa para a equipe e não chega ao agente', async () => {
    const { seguiu, consultas } = await rodar({ cota: { cota: 900, dentro: false } });
    expect(seguiu).toBe(false);
    expect(mocks.roteador).not.toHaveBeenCalled();
    expect(mocks.aviso).toHaveBeenCalledOnce();
    expect(mocks.passagem).toHaveBeenCalledOnce();
    expect(mocks.aviso.mock.invocationCallOrder[0]!, 'o aviso sai antes de a passagem armar o silêncio')
      .toBeLessThan(mocks.passagem.mock.invocationCallOrder[0]!);
    expect(mocks.passagem.mock.calls[0]?.[1]).toEqual({ tenantId: id(1), leadId: id(2), conversationId: id(3) });
    expect(mocks.passagem.mock.calls[0]?.[2]).toMatchObject({
      reason: 'cota_de_clientes',
      inboxTitle: expect.stringContaining('os clientes do plano deste mês acabaram'),
      conversationSummary: expect.stringContaining('O cliente não pediu uma pessoa'),
    });
    // A pergunta é sobre ESTE contato, nesta empresa.
    expect(consultas.find((c) => c.sql.includes('fn_cota_de_clientes'))?.params).toEqual([id(1), id(2)]);
    // A mensagem fica marcada para ser respondida quando a conversa voltar.
    expect(consultas.some((c) => c.sql.includes('update conversations') && c.params.includes('inbound_pendente_na_pausa'))).toBe(true);
  });

  it('⭐ dentro da cota: a IA atende', async () => {
    expect((await rodar({ cota: { cota: 900, dentro: true } })).seguiu).toBe(true);
    expect(mocks.passagem).not.toHaveBeenCalled();
  });

  it('cobrança desligada: nem consulta a cota', async () => {
    const { seguiu, consultas } = await rodar({ cota: { cota: 900, dentro: false }, ligada: false });
    expect(seguiu).toBe(true);
    expect(consultas.some((c) => c.sql.includes('fn_cota_de_clientes'))).toBe(false);
  });

  it('⭐ a leitura da cota falhou: a IA atende, e fica registrado', async () => {
    expect((await rodar({ cota: new Error('timeout') })).seguiu).toBe(true);
    expect(mocks.passagem).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith('cota de clientes não pôde ser lida — o turno SEGUE', expect.anything());
  });

  it('⭐ pedido de parar ou de falar com uma pessoa vence a cota: o turno registra o motivo certo', async () => {
    for (const mensagem of ['Para de me mandar mensagem', 'Quero falar com um atendente']) {
      expect((await rodar({ cota: { cota: 900, dentro: false }, mensagem })).seguiu, mensagem).toBe(true);
    }
    expect(mocks.passagem).not.toHaveBeenCalled();
  });
});
