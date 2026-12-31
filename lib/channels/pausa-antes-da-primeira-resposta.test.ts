/**
 * Leitura estrita da opção POR CONEXÃO de não pausar a IA antes da primeira
 * resposta (#6779): só o booleano `true` liga; todo o resto é desligado.
 */
import { describe, expect, it } from "vitest";

import {
  MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA,
  NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY,
  naoPausarAntesDaPrimeiraRespostaLigada,
} from "./pausa-antes-da-primeira-resposta";

describe("naoPausarAntesDaPrimeiraRespostaLigada — leitura estrita", () => {
  it("só o booleano true liga", () => {
    expect(
      naoPausarAntesDaPrimeiraRespostaLigada({
        [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: true,
      }),
    ).toBe(true);
  });

  it.each([
    ["true string", { [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: "true" }],
    ["1", { [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: 1 }],
    ["false", { [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: false }],
    ["null", { [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: null }],
    ["ausente", {}],
    ["metadata nulo", null],
    ["metadata indefinido", undefined],
    ["string solta", "lixo"],
  ])("%s → desligado", (_caso, metadata) => {
    expect(naoPausarAntesDaPrimeiraRespostaLigada(metadata)).toBe(false);
  });

  it("a chave e o motivo são nomes estáveis", () => {
    expect(NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY).toBe(
      "nao_pausar_antes_da_primeira_resposta",
    );
    expect(MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA).toBe("conexao_sem_resposta_do_contato");
  });
});
