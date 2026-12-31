import { describe, expect, it, vi } from 'vitest';

import type { Logger } from '../obs/logger';

import { comLeaseVivo } from './lease-vivo';

const dorme = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function logFalso() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
}

describe('comLeaseVivo', () => {
  it('bate o lease enquanto o handler roda e para quando ele termina', async () => {
    const renovar = vi.fn(async () => true);
    const log = logFalso();

    await comLeaseVivo({ renovar, intervaloMs: 10, log, jobId: 'j1' }, async () => {
      await dorme(75);
      return 'ok';
    });

    const bateram = renovar.mock.calls.length;
    expect(bateram).toBeGreaterThanOrEqual(3);

    // Depois de terminar, nenhum tique novo (timer limpo no finally).
    await dorme(40);
    expect(renovar.mock.calls.length).toBe(bateram);
  });

  it('o valor e o erro do handler atravessam a batida', async () => {
    const renovar = vi.fn(async () => true);

    await expect(
      comLeaseVivo({ renovar, intervaloMs: 10, log: logFalso() }, async () => 42),
    ).resolves.toBe(42);

    await expect(
      comLeaseVivo({ renovar, intervaloMs: 10, log: logFalso() }, async () => {
        throw new Error('falhou dentro');
      }),
    ).rejects.toThrow('falhou dentro');

    // O timer é limpo mesmo no erro.
    const antes = renovar.mock.calls.length;
    await dorme(40);
    expect(renovar.mock.calls.length).toBe(antes);
  });

  it('lease perdido encerra a batida (e o turno segue até o fim)', async () => {
    const renovar = vi.fn(async () => false);
    const log = logFalso();

    const resultado = await comLeaseVivo(
      { renovar, intervaloMs: 10, log, jobId: 'j2' },
      async () => {
        await dorme(80);
        return 'terminou';
      },
    );

    expect(resultado).toBe('terminou');
    // Uma batida só: a primeira já descobre que o job não é mais nosso.
    expect(renovar).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalled();
  });

  it('batida que lança não derruba o turno', async () => {
    const renovar = vi.fn(async () => {
      throw new Error('banco fora');
    });
    const log = logFalso();

    await expect(
      comLeaseVivo({ renovar, intervaloMs: 10, log }, async () => {
        await dorme(40);
        return 'ok';
      }),
    ).resolves.toBe('ok');
    expect(log.warn).toHaveBeenCalled();
  });

  it('para de renovar no teto: handler travado não segura o lease para sempre', async () => {
    vi.useFakeTimers();
    try {
      // Relógio injetado, andando junto com os timers falsos (padrão do worker:
      // lease 600 s → intervalo 200 s, teto 1800 s).
      let t = 0;
      const agora = () => t;
      const anda = async (ms: number) => {
        t += ms;
        await vi.advanceTimersByTimeAsync(ms);
      };
      const renovar = vi.fn(async () => true);
      const log = logFalso();
      let solta!: () => void;
      const travado = new Promise<void>((resolve) => {
        solta = resolve;
      });

      const turno = comLeaseVivo(
        { renovar, intervaloMs: 200_000, tetoMs: 1_800_000, agora, log, jobId: 'j3' },
        () => travado,
      );

      for (let i = 0; i < 8; i++) await anda(200_000);
      // Batidas aos 200…1600 s; a dos 1800 s já esbarra no teto.
      expect(renovar).toHaveBeenCalledTimes(8);
      await anda(200_000);
      expect(renovar).toHaveBeenCalledTimes(8);
      expect(log.warn).toHaveBeenCalledWith(
        expect.stringContaining('teto'),
        expect.objectContaining({ job_id: 'j3', teto_ms: 1_800_000 }),
      );

      // Uma hora depois, com o handler ainda preso: nenhuma batida nova.
      for (let i = 0; i < 18; i++) await anda(200_000);
      expect(renovar).toHaveBeenCalledTimes(8);

      solta();
      await turno;
    } finally {
      vi.useRealTimers();
    }
  });

  it('intervalo 0/ausente não liga timer nenhum', async () => {
    const renovar = vi.fn(async () => true);
    await comLeaseVivo({ renovar, intervaloMs: 0, log: logFalso() }, async () => 'ok');
    expect(renovar).not.toHaveBeenCalled();
  });
});
