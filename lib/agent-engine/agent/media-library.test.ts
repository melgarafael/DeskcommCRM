import { describe, expect, it, vi } from 'vitest';

import {
  copyLibraryImage,
  describeSendImage,
  extensionOf,
  imagemJaEnviada,
  loadMediaLibrary,
  MAX_IMAGENS_POR_TURNO,
  type MediaLibraryItem,
} from './media-library';

const item: MediaLibraryItem = {
  slug: 'grade-horarios',
  title: 'Grade de horários',
  when_to_use: 'quando perguntarem horários',
  storage_path: 'org/library/grade-horarios.jpg',
  mime: 'image/jpeg',
  size_bytes: 1000,
  default_caption: 'Segue a grade 😉',
};

describe('media-library', () => {
  it('descreve a ferramenta com apelido, quando usar e o limite por turno', () => {
    const d = describeSendImage([item]);
    expect(d).toContain('"grade-horarios"');
    expect(d).toContain('quando perguntarem horários');
    expect(d).toContain(String(MAX_IMAGENS_POR_TURNO));
  });

  it('load devolve [] quando a leitura falha (sem biblioteca = só texto)', async () => {
    const pool = { query: vi.fn().mockRejectedValue(new Error('relation does not exist')) };
    expect(await loadMediaLibrary(pool as never, 'org')).toEqual([]);
  });

  it('load devolve as linhas ativas', async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [item] }) };
    expect(await loadMediaLibrary(pool as never, 'org')).toEqual([item]);
  });

  it('imagemJaEnviada: true quando há linha, false quando não', async () => {
    const q = vi.fn().mockResolvedValueOnce({ rows: [{}] }).mockResolvedValueOnce({ rows: [] });
    const pool = { query: q };
    expect(await imagemJaEnviada(pool as never, 'o', 'c', 's')).toBe(true);
    expect(await imagemJaEnviada(pool as never, 'o', 'c', 's')).toBe(false);
  });

  it('copyLibraryImage: ok, erro do storage e exceção', async () => {
    const mk = (copy: () => Promise<{ error: { message: string } | null }>) =>
      ({ storage: { from: () => ({ copy }) } }) as never;
    expect(await copyLibraryImage(mk(async () => ({ error: null })), 'a', 'b')).toEqual({ ok: true });
    expect(await copyLibraryImage(mk(async () => ({ error: { message: 'nao achou' } })), 'a', 'b')).toEqual({
      ok: false,
      reason: 'nao achou',
    });
    expect(
      await copyLibraryImage(
        mk(async () => {
          throw new Error('rede');
        }),
        'a',
        'b',
      ),
    ).toEqual({ ok: false, reason: 'rede' });
  });

  it('extensionOf', () => {
    expect(extensionOf('image/png')).toBe('png');
    expect(extensionOf('image/jpeg')).toBe('jpg');
  });
});
