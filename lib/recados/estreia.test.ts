/**
 * A estreia (desenho: C5). A faixa de estreia diz "Nada é buscado até amanhã":
 * a frase só é verdadeira se a faixa nunca valer junto com a busca liberada.
 */
import { describe, expect, it } from "vitest";

import { buscaLiberada, estreiaEmCurso } from "./estreia";

const AGORA = Date.UTC(2027, 0, 12, 12);
const HORA = 60 * 60 * 1000;
/** Cada fato: nunca aconteceu, há 1 h, há 25 h. */
const QUANDO = [null, AGORA - HORA, AGORA - 25 * HORA] as const;

describe("estreia", () => {
  it("em nenhuma combinação de fatos a faixa de estreia vale com a busca já liberada", () => {
    let emCurso = 0;
    for (const avisoExibidoEm of QUANDO)
      for (const estreiaFechadaEm of QUANDO)
        for (const apresentacaoVistaEm of QUANDO)
          for (const pediuParaVerEm of QUANDO) {
            const fatos = { avisoExibidoEm, estreiaFechadaEm, apresentacaoVistaEm, pediuParaVerEm };
            if (!estreiaEmCurso(fatos, AGORA)) continue;
            emCurso++;
            expect(buscaLiberada(fatos, AGORA), JSON.stringify(fatos)).toBe(false);
          }
    // Controle: a faixa vale antes de ser desenhada e nas primeiras 24 h.
    expect(emCurso).toBe(2);
  });

  it("a busca sai 24 h depois de a faixa ser desenhada, ou assim que alguém pede para ver", () => {
    const nada = { avisoExibidoEm: null, estreiaFechadaEm: null, apresentacaoVistaEm: null, pediuParaVerEm: null };
    expect(buscaLiberada(nada, AGORA)).toBe(false);
    expect(buscaLiberada({ ...nada, avisoExibidoEm: AGORA - 24 * HORA + 1 }, AGORA)).toBe(false);
    expect(buscaLiberada({ ...nada, avisoExibidoEm: AGORA - 24 * HORA }, AGORA)).toBe(true);
    expect(buscaLiberada({ ...nada, pediuParaVerEm: AGORA }, AGORA)).toBe(true);
    // Fechar a faixa ou abrir a apresentação não libera nada.
    expect(buscaLiberada({ ...nada, estreiaFechadaEm: AGORA, apresentacaoVistaEm: AGORA }, AGORA)).toBe(false);
  });
});
