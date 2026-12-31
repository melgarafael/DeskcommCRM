import { describe, expect, it } from "vitest";

import {
  CHAVE_LIGAR_GRUPOS_NOVOS,
  lerLigarGruposNovos,
  metadataComLigarGruposNovos,
} from "./grupos-novos";

describe("lerLigarGruposNovos (#5849)", () => {
  it("a chave AUSENTE é desligada — é o comportamento de hoje, sem migration", () => {
    expect(lerLigarGruposNovos({})).toBe(false);
    expect(lerLigarGruposNovos(undefined)).toBe(false);
    expect(lerLigarGruposNovos(null)).toBe(false);
  });

  it("só `true` liga: texto, 1 e objeto são desligados (a régua da casa)", () => {
    expect(lerLigarGruposNovos({ [CHAVE_LIGAR_GRUPOS_NOVOS]: true })).toBe(true);
    for (const valor of ["true", 1, { ligado: true }, []]) {
      expect(lerLigarGruposNovos({ [CHAVE_LIGAR_GRUPOS_NOVOS]: valor })).toBe(false);
    }
  });

  it("metadata que não é objeto (array, texto, número) não liga nada", () => {
    expect(lerLigarGruposNovos([{ [CHAVE_LIGAR_GRUPOS_NOVOS]: true }])).toBe(false);
    expect(lerLigarGruposNovos('{"ligar_grupos_novos":true}')).toBe(false);
    expect(lerLigarGruposNovos(7)).toBe(false);
  });
});

describe("metadataComLigarGruposNovos (#5849)", () => {
  it("grava a chave convertendo o metadata em objeto quando ele não é", () => {
    expect(metadataComLigarGruposNovos(null, true)).toEqual({ [CHAVE_LIGAR_GRUPOS_NOVOS]: true });
  });

  it("preserva as OUTRAS chaves da conexão (a liberação da leitura e as da IA)", () => {
    // Uma escrita não pode desfazer a outra: as duas moram no mesmo metadata.
    const antes = {
      leitura_de_grupos_liberada: true,
      guardar_historico: "90",
      ai_gate: { mode: "off" },
    };
    expect(metadataComLigarGruposNovos(antes, true)).toEqual({
      ...antes,
      [CHAVE_LIGAR_GRUPOS_NOVOS]: true,
    });
  });

  it("desligar mantém a chave gravada como `false` (e não some com ela)", () => {
    expect(metadataComLigarGruposNovos({ [CHAVE_LIGAR_GRUPOS_NOVOS]: true }, false)).toEqual({
      [CHAVE_LIGAR_GRUPOS_NOVOS]: false,
    });
  });
});
