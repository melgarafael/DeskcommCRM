import { describe, expect, it, vi } from 'vitest';

import { temAudioSemResposta } from './pausa-por-audio';

describe('áudio pausa a IA', () => {
  it('consulta áudio pendente filtrando organização e conversa', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{}] }).mockResolvedValueOnce({ rows: [] });
    const db = { query } as never;
    expect(await temAudioSemResposta(db, 'org', 'conv')).toBe(true);
    expect(await temAudioSemResposta(db, 'org', 'conv')).toBe(false);
    expect(query.mock.calls[0]?.[1]).toEqual(['org', 'conv']);
  });
});
