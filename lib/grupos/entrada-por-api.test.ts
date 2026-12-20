import { describe, expect, it } from "vitest";

import {
  CHAVE_CONTROLE_DE_ENTRADA_POR_API,
  lerControleDeEntradaPorApi,
  metadataComControleDeEntradaPorApi,
} from "./entrada-por-api";

describe("controle de entrada por API — a chave no metadata da conexão (#6346)", () => {
  it("ausente é desligada (o padrão seguro)", () => {
    expect(lerControleDeEntradaPorApi(undefined)).toBe(false);
    expect(lerControleDeEntradaPorApi(null)).toBe(false);
    expect(lerControleDeEntradaPorApi({})).toBe(false);
  });

  it("só `true` explícito liga; texto, número, objeto e lista ficam desligados", () => {
    expect(lerControleDeEntradaPorApi({ [CHAVE_CONTROLE_DE_ENTRADA_POR_API]: true })).toBe(true);
    for (const valor of ["true", 1, { x: 1 }, [], false]) {
      expect(lerControleDeEntradaPorApi({ [CHAVE_CONTROLE_DE_ENTRADA_POR_API]: valor })).toBe(false);
    }
    expect(lerControleDeEntradaPorApi(["true"])).toBe(false);
  });

  it("grava UMA chave e preserva as outras do metadata da conexão", () => {
    expect(
      metadataComControleDeEntradaPorApi(
        { ligar_grupos_novos: true, leitura_de_grupos_liberada: true },
        true,
      ),
    ).toEqual({
      ligar_grupos_novos: true,
      leitura_de_grupos_liberada: true,
      [CHAVE_CONTROLE_DE_ENTRADA_POR_API]: true,
    });
    expect(metadataComControleDeEntradaPorApi("lixo", false)).toEqual({
      [CHAVE_CONTROLE_DE_ENTRADA_POR_API]: false,
    });
  });
});
