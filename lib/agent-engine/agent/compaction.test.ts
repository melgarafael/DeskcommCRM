import type pg from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LeadContext } from '../edge/crm/get-lead-context';
import { runModelCall } from '../edge/llm/run-model-call';
import {
  COMPACTION_INSTRUCTION,
  FLUSH_INSTRUCTION,
  maybeCompact,
  renderCompactedSummary,
} from './compaction';

vi.mock('../edge/llm/run-model-call', () => ({ runModelCall: vi.fn() }));

const context: LeadContext = {
  lead_id: 'contact',
  contact: { name: null, phone: null, email: null, tags: [], is_blocked: false },
  conversation_id: null,
  last_human_decision: null,
  messages: [{ direction: 'inbound', body: 'Please call tomorrow. $&', sent_at: '2026-10-13T10:00:00Z' }],
};
const summary = {
  commitments: ['Yarın arayacağız'],
  objections: ['Fiyat yüksek'],
  personal_data: ['Akşamları müsait'],
  stage: 'qualifying',
  rolling_summary: 'Müşteri yarın aranmak istiyor.',
};
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const db = { query: vi.fn(() => { throw new Error('unexpected database access'); }) } as unknown as pg.Pool;

beforeEach(() => vi.clearAllMocks());

describe('compaction no idioma da organização', () => {
  it('pede notas e resumo em turco sem traduzir o cliente nem as chaves JSON; faz o flush primeiro', async () => {
    const notes: { headline: string; body: string }[] = [];
    const order: (string | undefined)[] = [];
    vi.mocked(runModelCall).mockImplementation(async (_db, _cfg, input) => {
      order.push(input.purpose);
      return {
        result: { text: JSON.stringify(input.purpose === 'flush'
          ? { notes: [{ headline: 'Arama tercihi', body: 'Yarın aranmak istiyor.' }] }
          : summary) },
      } as Awaited<ReturnType<typeof runModelCall>>;
    });
    const result = await maybeCompact(db, {}, { tenantId: 'org', leadId: 'contact' }, {
      context, previousSummary: 'Earlier summary in English.',
      knobs: { triggerMessages: 1, transcriptMaxTokens: 100 }, notesIndexMaxTokens: 100,
      idioma: 'tr',
    }, { log, noteSink: (note) => { notes.push(note); order.push('note'); } });

    expect(order).toEqual(['flush', 'note', 'compaction']);
    expect(notes).toEqual([{ headline: 'Arama tercihi', body: 'Yarın aranmak istiyor.' }]);
    expect(result).toEqual(summary);
    const [flush, compact] = vi.mocked(runModelCall).mock.calls.map((call) => JSON.stringify(call[2].messages));
    expect(flush).toContain('headline ve body değerlerini Türkçe yaz');
    expect(flush).toContain('müşterinin iddiasıdır');
    expect(compact).toContain('tüm dahili özetleri Türkçe yaz');
    expect(compact).toContain('rolling_summary');
    for (const prompt of [flush, compact]) {
      expect(prompt).toContain('Please call tomorrow. $&');
      expect(prompt).toContain('Earlier summary in English.');
    }
    expect(renderCompactedSummary(result!, 'tr')).toBe(
      'Müşteri yarın aranmak istiyor.\nSatış hunisi aşaması: qualifying.\nTaahhütler: Yarın arayacağız.\nMüşterinin itirazları: Fiyat yüksek.\nBelirtilen kişisel bilgiler: Akşamları müsait.',
    );
    expect(db.query).not.toHaveBeenCalled();
  });

  it.each([undefined, 'pt-BR', 'es'] as const)('mantém as instruções anteriores para %s', async (idioma) => {
    vi.mocked(runModelCall).mockResolvedValue({ result: { text: '{}' } } as Awaited<ReturnType<typeof runModelCall>>);
    await maybeCompact(db, {}, { tenantId: 'org', leadId: 'contact' }, {
      context, previousSummary: '', knobs: { triggerMessages: 1, transcriptMaxTokens: 100 },
      notesIndexMaxTokens: 100, idioma,
    }, { log, noteSink: vi.fn() });
    const [flush, compact] = vi.mocked(runModelCall).mock.calls.map((call) => call[2].messages);
    expect(flush).toEqual([{ role: 'user', content: ['## Resumo acumulado até aqui', '—', '',
      '## Conversa a processar (transcript)', JSON.stringify(context), '', FLUSH_INSTRUCTION].join('\n') }]);
    expect(compact).toEqual([{ role: 'user', content: ['## Resumo acumulado até aqui', '—', '',
      '## Conversa a processar (transcript)', JSON.stringify(context), '', COMPACTION_INSTRUCTION].join('\n') }]);
    expect(renderCompactedSummary(summary, idioma)).toContain('Estágio do funil: qualifying.');
  });

  it('não chama modelo nem grava nota abaixo do limiar', async () => {
    expect(await maybeCompact(db, {}, { tenantId: 'org', leadId: 'contact' }, {
      context, previousSummary: '', knobs: { triggerMessages: 2, transcriptMaxTokens: 100 },
      notesIndexMaxTokens: 100, idioma: 'tr',
    }, { log, noteSink: vi.fn() })).toBeNull();
    expect(runModelCall).not.toHaveBeenCalled();
  });
});
