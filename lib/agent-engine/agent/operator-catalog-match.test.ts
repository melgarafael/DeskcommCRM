import { describe, expect, it, vi } from 'vitest';

import { matchSentCatalogPrices } from './operator-catalog-match';
import type { OperatorEvidenceMessage } from './operator-evidence';
import type { Queryable } from '../queue/queue';

const url = 'https://loja.example/kit';
const product = { preco_cents: '8550', descricao: 'Kit, checkout de exemplo: ' + url, updated_at: '2026-01-01T12:00:00Z' };
const sent: OperatorEvidenceMessage = {
  id: 'message', direction: 'outbound', source: 'text', author: 'IA',
  sentAt: '2026-01-02T12:00:00Z', text: 'R$42,75 por unidade. Leve duas por R$85,50. ' + url,
};

function dbWith(rows = [product]) {
  const query = vi.fn().mockResolvedValue({ rows });
  return { db: { query } as Queryable, query };
}

describe('preço e checkout na mensagem enviada', () => {
  it('confere o total do kit na mesma linha de catálogo e expõe só o trecho já enviado', async () => {
    const { db, query } = dbWith();
    expect(await matchSentCatalogPrices(db, 'tenant', [sent])).toEqual([{ message_id: 'message', price: 'R$85,50' }]);
    expect(query.mock.calls[0]![0]).toContain("organization_id=$1 and ativo and moeda='BRL'");
    expect(query.mock.calls[0]![1]).toEqual(['tenant', [4275, 8550]]);
  });

  it.each([
    { direction: 'inbound' as const }, { source: 'caption' as const }, { source: 'unavailable' as const },
    { truncated: true }, { text: url }, { text: 'R$85,50' }, { text: url + '?price=R$85,50' },
  ])('dispensa a leitura de catálogo sem saída de texto completa com preço e link: %j', async (changes) => {
    const { db, query } = dbWith();
    expect(await matchSentCatalogPrices(db, 'tenant', [{ ...sent, ...changes }])).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    'R$42,75 ' + url, 'R$85,500 ' + url, 'R$85,50 ' + url + '2', 'R$85,50 ' + url + '?outro=1',
    'R$85,50 https://outra.example/?proximo=' + url,
  ])('exige o valor completo e o destino literal do catálogo: %s', async (text) => {
    expect(await matchSentCatalogPrices(dbWith().db, 'tenant', [{ ...sent, text }])).toEqual([]);
  });

  it.each([
    [{ ...product, descricao: 'Foto: ' + url }],
    [{ ...product, descricao: 'checkout: ' + url + ' checkout: https://outra.example/' }],
    [{ ...product, updated_at: '2026-01-03T12:00:00Z' }],
    [product, product],
    [{ ...product, preco_cents: '10000' }, { ...product, descricao: 'checkout: https://outra.example/' }],
  ])('descarta cadastro incompatível ou ambíguo', async (...rows) => {
    expect(await matchSentCatalogPrices(dbWith(rows).db, 'tenant', [sent])).toEqual([]);
  });

  it('aceita preço sem centavos e o separador brasileiro de milhar', async () => {
    for (const [price, cents] of [['R$100', '10000'], ['R$ 1.085,50', '108550']]) {
      const result = await matchSentCatalogPrices(dbWith([{ ...product, preco_cents: cents! }]).db,
        'tenant', [{ ...sent, text: price + ' ' + url }]);
      expect(result).toEqual([{ message_id: 'message', price }]);
    }
  });
});
