import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { gatilhoQueCasou, idiomaDaMensagem, parseFluxoDoTurno } from "@/lib/extensions/fluxo-do-turno";

/**
 * O DETECTOR DE IDIOMA DO HOST NÃO TOMA UMA FRASE BRASILEIRA POR OUTRO IDIOMA.
 *
 * `idiomaDaMensagem` decide entre o fluxo da extensão assumir a conversa e a IA responder. Uma
 * palavra corrente do português numa lista de outro idioma (um falso amigo) faz a frase
 * brasileira ganhar por pluralidade, e o cliente recebe a resposta em híndi latino ou espanhol.
 * Foi o que o Verificador mediu com o pacote real: "me manda o report de vendas de 5 mil" dava
 * hi-Latn por causa de "mil", e o cliente recebia "Yeh report kis service ki hai?".
 *
 * Desde a S1a round 3 (V5), o turno só fala os idiomas `completo` de `REGISTRO_DE_IDIOMAS`
 * (pt-BR e es): o híndi latino e o inglês não são mais detectados, e o fluxo do #3063 nesses
 * idiomas está guardado em `extensoes/fatias/`. A cerca continua com dois corpos fechados:
 *  - pt-BR: nunca es. Esvaziar a lista do es passaria aqui;
 *  - legítimas de es: continuam detectadas. Manter os falsos amigos passaria aqui.
 * E o híndi latino que o #3063 pedia agora vai para a IA (`null`), nunca para outro idioma.
 */

const PT_BR: readonly string[] = [
  // As 5 do Verificador ("mil").
  "me manda o report de vendas de 5 mil",
  "manda o report do mês, meta de 10 mil",
  "o report de vendas deu 3 mil",
  "cadê o report? ficou em 2 mil",
  "manda o report das vendas de 5 mil",
  // Uma ou mais por token removido.
  "mil desculpas pelo atraso",
  "é mera burocracia",
  "o report é mera formalidade",
  "esqueci a bata",
  "bata na porta do report",
  "esta consulta foi cancelada",
  "esta consulta tem informe",
  "o informe de rendimentos esta pronto?",
  "todavia é caro",
  "todavia ainda falta o report",
  "me informe o estado do pedido",
  "informe o estado da conta",
  // "status" (en) e "mila"/"mili" (hi-Latn, nomes próprios), medidos pelo Arquiteto.
  "status do report",
  "qual o status do report",
  "mila mandou o report",
  "a mila ja mandou?",
  "mili mandou o report",
  "a mili ja mandou?",
  "cade o report da mili",
  "report da mili",
  "manda o report pra mili",
  "mili, o report esta pronto?",
];

const HI_LATN: readonly string[] = [
  "kab milega",
  "report taiyar hai?",
  "mera report mil gaya",
  "report kab milega",
  "mera report kahan hai",
  "mujhe report mila",
  "mujhe report mili",
  "meri report nahi mili",
];

const ES: readonly string[] = [
  "quiero mi informe",
  "mi informe esta listo?",
  "donde esta mi informe",
  "cuando esta listo mi informe",
  "hola, mi informe",
];

const pacote = JSON.parse(
  readFileSync(
    join(__dirname, "..", "..", "extensoes", "pacotes", "deskcomm", "consulta-de-laudos-1.0.0.json"),
    "utf8",
  ),
) as { contributions: { turn_flow: unknown } };
const fluxo = parseFluxoDoTurno(pacote.contributions.turn_flow);

describe("o detector de idioma não toma frase brasileira por outro idioma", () => {
  it.each(PT_BR)("pt-BR: %s — nunca es", (frase) => {
    expect(idiomaDaMensagem(frase)).not.toBe("es");
  });

  it.each(PT_BR)("pt-BR: %s — o pacote real não engaja em outro idioma", (frase) => {
    const idioma = idiomaDaMensagem(frase);
    if (idioma === null || idioma === "pt-BR") return;
    expect(gatilhoQueCasou(fluxo, frase, idioma), `engajou em ${idioma}`).toBeNull();
  });
});

describe("a limpeza não esvaziou o espanhol, e o híndi latino vai para a IA", () => {
  it.each(HI_LATN)("hi-Latn não é idioma do turno: %s → null", (frase) => {
    expect(idiomaDaMensagem(frase)).toBeNull();
  });

  it.each(ES)("es legítimo continua detectado: %s", (frase) => {
    expect(idiomaDaMensagem(frase)).toBe("es");
  });

  it("o pacote real ainda engaja no espanhol legítimo", () => {
    expect(gatilhoQueCasou(fluxo, "mi informe esta listo?", "es")).not.toBeNull();
  });
});

/**
 * O medido, frase a frase, INCLUSIVE O CUSTO ACEITO. Um `null` aqui é de propósito: a frase cai
 * para a IA (o erro barato). Com o V5, o inglês e o híndi latino são `null` porque o turno não
 * os serve, e as frases brasileiras com "report" passam a ser pt-BR pela classe fechada do
 * português ("o", "do", "ja") — sem engajar, porque o gatilho pt-BR é `laudo`, não `report`.
 */
const MEDIDO: readonly (readonly [frase: string, idioma: string | null])[] = [
  ["status do report", "pt-BR"],
  ["qual o status do report", "pt-BR"],
  ["status do laudo", "pt-BR"], // o gatilho pt-BR `laudo` engaja (abaixo)
  ["what is the status of my report", null],
  ["is my report ready?", null],
  ["report status?", null], // custo aceito
  ["status?", null], // custo aceito
  ["mila mandou o report", "pt-BR"],
  ["a mila ja mandou?", "pt-BR"],
  ["mujhe report mila", null],
  ["report kab milega", null],
  ["report taiyar hai?", null],
  ["report mila?", null], // custo aceito
  ["mili mandou o report", "pt-BR"],
  ["mujhe report mili", null],
  ["report mili?", null], // custo aceito
];

describe("status, mila e mili: o medido no V5, com o custo aceito escrito", () => {
  it.each(MEDIDO)("%s → %s", (frase, esperado) => {
    expect(idiomaDaMensagem(frase)).toBe(esperado);
  });

  it("status do laudo engaja o gatilho pt-BR do pacote real", () => {
    expect(gatilhoQueCasou(fluxo, "status do laudo", "pt-BR")).not.toBeNull();
  });
});
