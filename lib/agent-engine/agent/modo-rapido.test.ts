import { describe, expect, it, vi } from 'vitest';

import {
  FRASE_DO_ENVIO_NO_MODO_RAPIDO,
  carregarModoRapidoDoCanal,
  descricaoDoEnvioNoModoRapido,
  modoRapidoNoMetadata,
  pausaEntreBolhasMs,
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

describe('pausaEntreBolhasMs', () => {
  it('desligado, sem knobs: a fórmula de sempre (1200 + até 800)', () => {
    expect(pausaEntreBolhasMs(undefined, false, () => 0)).toBe(1200);
    expect(pausaEntreBolhasMs(null, false, () => 0.5)).toBe(1600);
  });

  it('desligado, com knobs da conexão: throttle + sorteio até o jitter', () => {
    expect(pausaEntreBolhasMs({ throttleMs: 2000, jitterMaxMs: 1000 }, false, () => 0.5)).toBe(2500);
  });

  it('ligado: pausa 0, mesmo com knobs altos, e não sorteia', () => {
    const aleatorio = vi.fn(() => 0.9);
    expect(pausaEntreBolhasMs({ throttleMs: 5000, jitterMaxMs: 3000 }, true, aleatorio)).toBe(0);
    expect(pausaEntreBolhasMs(undefined, true, aleatorio)).toBe(0);
    expect(aleatorio).not.toHaveBeenCalled();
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
