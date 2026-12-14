/**
 * `texto_sobre_cor`: a cor do texto sobre a cor secundária e sobre a cor da bolha. O padrão é o
 * cálculo de contraste; `claro` e `escuro` valem no lugar dele, e a tela só AVISA quando a
 * escolha fica abaixo de 4,5:1.
 */
import { describe, expect, it } from "vitest";

import { razaoDeContraste } from "@/lib/branding/contraste";

import {
  escolhaComPoucoContraste,
  TEXTO_CLARO,
  TEXTO_ESCURO,
  textoFixoSobreCor,
  textoSobreCor,
} from "./texto-sobre-cor";

const VERDE_MEDIO = "#0db044";
const AZUL_ESCURO = "#0b3d91";
const AMARELO = "#ffeb3b";

describe("textoSobreCor", () => {
  it.each([
    ["claro", VERDE_MEDIO, TEXTO_CLARO],
    ["claro", AMARELO, TEXTO_CLARO],
    ["escuro", AZUL_ESCURO, TEXTO_ESCURO],
    ["escuro", AMARELO, TEXTO_ESCURO],
  ])("%s sobre %s vale a escolha, e não o cálculo", (escolha, cor, esperado) => {
    expect(textoSobreCor(cor, escolha)).toBe(esperado);
  });

  it.each([undefined, null, "automatico", "", "branco", 5, {}])(
    "escolha %j cai no cálculo de contraste",
    (escolha) => {
      expect(textoFixoSobreCor(escolha)).toBeNull();
      // O cálculo dá texto legível nas três cores.
      for (const cor of [VERDE_MEDIO, AZUL_ESCURO, AMARELO]) {
        expect(razaoDeContraste(cor, textoSobreCor(cor, escolha))).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it("o caso que motivou o campo: no verde médio o cálculo escolhe escuro, e `claro` devolve branco", () => {
    expect(textoSobreCor(VERDE_MEDIO, "automatico")).not.toBe(TEXTO_CLARO);
    expect(textoSobreCor(VERDE_MEDIO, "claro")).toBe("#ffffff");
  });
});

describe("escolhaComPoucoContraste", () => {
  it.each([
    ["claro sobre verde médio", VERDE_MEDIO, "claro", true],
    ["claro sobre amarelo", AMARELO, "claro", true],
    ["claro sobre azul escuro", AZUL_ESCURO, "claro", false],
    ["escuro sobre azul escuro", AZUL_ESCURO, "escuro", true],
    ["escuro sobre amarelo", AMARELO, "escuro", false],
    ["automático nunca avisa", VERDE_MEDIO, "automatico", false],
    ["ausente nunca avisa", VERDE_MEDIO, undefined, false],
  ])("%s", (_nome, cor, escolha, esperado) => {
    expect(escolhaComPoucoContraste(cor, escolha)).toBe(esperado);
  });
});
