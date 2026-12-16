import { describe, expect, it, vi } from 'vitest';

import {
  FRASE_DO_ENVIO_NO_MODO_RAPIDO,
  carregarModoRapidoDoCanal,
  descricaoDoEnvioNoModoRapido,
  modoRapidoNoMetadata,
  raciocinioDoModoRapido,
  valorLigaOModoRapido,
} from './modo-rapido';

const ORG = '11111111-1111-4111-8111-111111111111';
const CANAL = '44444444-4444-4444-8444-444444444444';

describe('modo rápido — só o booleano true liga', () => {
  it.each([
    ['true booleano', true, true],
    ['ausente', undefined, false],
    ['null', null, false],
    ['false', false, false],
    ['string "true"', 'true', false],
    ['número 1', 1, false],
    ['objeto', { ligado: true }, false],
  ])('%s', (_nome, valor, esperado) => {
    expect(valorLigaOModoRapido(valor)).toBe(esperado);
    expect(modoRapidoNoMetadata({ modo_rapido: valor })).toBe(esperado);
  });

  it('metadata sem forma de objeto = desligado', () => {
    expect(modoRapidoNoMetadata(null)).toBe(false);
    expect(modoRapidoNoMetadata('{"modo_rapido":true}')).toBe(false);
    expect(modoRapidoNoMetadata([true])).toBe(false);
  });
});

describe('carregarModoRapidoDoCanal', () => {
  it('lê a chave da conexão, filtrando organização e id', async () => {
    const query = vi.fn(async () => ({ rows: [{ modo_rapido: true }] }));
    await expect(carregarModoRapidoDoCanal({ query } as never, ORG, CANAL)).resolves.toBe(true);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/from channel_sessions/);
    expect(sql).toMatch(/metadata->'modo_rapido'/);
    expect(sql).toMatch(/organization_id = \$1 and id = \$2/);
    // Só conexão de chat no site: em WhatsApp a pausa 0 afrouxaria o anti-ban.
    expect(sql).toMatch(/provider = 'webchat'/);
    expect(params).toEqual([ORG, CANAL]);
  });

  it.each([
    ['string "true"', [{ modo_rapido: 'true' }]],
    ['número 1', [{ modo_rapido: 1 }]],
    ['sem a chave', [{ modo_rapido: null }]],
    ['conexão não encontrada', []],
  ])('%s → desligado', async (_nome, rows) => {
    const query = vi.fn(async () => ({ rows }));
    await expect(carregarModoRapidoDoCanal({ query } as never, ORG, CANAL)).resolves.toBe(false);
  });

  it('falha de leitura não derruba o turno: vale desligado', async () => {
    const query = vi.fn(async () => {
      throw new Error('conexão caiu');
    });
    await expect(carregarModoRapidoDoCanal({ query } as never, ORG, CANAL)).resolves.toBe(false);
  });
});

describe('raciocinioDoModoRapido', () => {
  it('desligado não acrescenta a chave reasoning (a chamada sai como antes)', () => {
    expect(raciocinioDoModoRapido(false)).toEqual({});
    expect('reasoning' in raciocinioDoModoRapido(false)).toBe(false);
  });
  it("ligado pede reasoning 'none'", () => {
    expect(raciocinioDoModoRapido(true)).toEqual({ reasoning: 'none' });
  });
});

describe('descricaoDoEnvioNoModoRapido', () => {
  const base = 'Envia UMA mensagem ao lead.';
  it('desligado: a descrição sai idêntica', () => {
    expect(descricaoDoEnvioNoModoRapido(base, false)).toBe(base);
  });
  it('ligado: acrescenta a frase das chamadas em paralelo, sem tirar nada', () => {
    const d = descricaoDoEnvioNoModoRapido(base, true);
    expect(d.startsWith(base)).toBe(true);
    expect(d).toBe(base + FRASE_DO_ENVIO_NO_MODO_RAPIDO);
    expect(d).toMatch(/MESMO passo/);
    expect(d).toMatch(/espere o resultado/);
  });
});
