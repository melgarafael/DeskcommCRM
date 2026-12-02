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
 * Dois corpos fechados, e nenhum basta sozinho:
 *  - pt-BR: nunca hi-Latn nem es. Esvaziar as listas passaria aqui;
 *  - legítimas de hi-Latn e es: continuam detectadas. Manter os falsos amigos passaria aqui.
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
  it.each(PT_BR)("pt-BR: %s — nem hi-Latn nem es", (frase) => {
    const idioma = idiomaDaMensagem(frase);
    expect(idioma).not.toBe("hi-Latn");
    expect(idioma).not.toBe("es");
  });

  it.each(PT_BR)("pt-BR: %s — o pacote real não engaja em outro idioma", (frase) => {
    const idioma = idiomaDaMensagem(frase);
    if (idioma === null || idioma === "pt-BR") return;
    expect(gatilhoQueCasou(fluxo, frase, idioma), `engajou em ${idioma}`).toBeNull();
  });
});

describe("a limpeza não esvaziou o que o #3063 pediu", () => {
  it.each(HI_LATN)("hi-Latn legítimo continua detectado: %s", (frase) => {
    expect(idiomaDaMensagem(frase)).toBe("hi-Latn");
  });

  it.each(ES)("es legítimo continua detectado: %s", (frase) => {
    expect(idiomaDaMensagem(frase)).toBe("es");
  });

  it("o pacote real ainda engaja no híndi latino e no espanhol legítimos", () => {
    expect(gatilhoQueCasou(fluxo, "report kab milega", "hi-Latn")).not.toBeNull();
    expect(gatilhoQueCasou(fluxo, "mi informe esta listo?", "es")).not.toBeNull();
  });
});

/**
 * O que a decisão do Arquiteto mediu, frase a frase, INCLUSIVE O CUSTO ACEITO. Um `null` aqui é
 * de propósito: a frase curta cai para a IA (o erro barato) para que a frase brasileira não
 * engaje o fluxo em outro idioma (o defeito). Quem "consertar" um destes `null` devolvendo o
 * token à lista reabre o falso amigo.
 */
const MEDIDO: readonly (readonly [frase: string, idioma: string | null])[] = [
  // "status" saiu do en.
  ["status do report", null],
  ["qual o status do report", null],
  ["status do laudo", "pt-BR"], // ganho: o gatilho pt-BR `laudo` passa a poder engajar
  ["what is the status of my report", "en"],
  ["is my report ready?", "en"],
  ["report status?", null], // custo aceito
  ["status?", null], // custo aceito
  // "mila" saiu do hi-Latn.
  ["mila mandou o report", null],
  ["a mila ja mandou?", null],
  ["mujhe report mila", "hi-Latn"],
  ["report kab milega", "hi-Latn"],
  ["report taiyar hai?", "hi-Latn"],
  ["report mila?", null], // custo aceito
  // "mili" saiu do hi-Latn pela mesma régua: "mili mandou o report" dava hi-Latn E o gatilho casava.
  ["mili mandou o report", null],
  ["mujhe report mili", "hi-Latn"],
  ["report mili?", null], // custo aceito
];

describe("status, mila e mili: o medido, com o custo aceito escrito", () => {
  it.each(MEDIDO)("%s → %s", (frase, esperado) => {
    expect(idiomaDaMensagem(frase)).toBe(esperado);
  });

  it("status do laudo engaja o gatilho pt-BR do pacote real", () => {
    expect(gatilhoQueCasou(fluxo, "status do laudo", "pt-BR")).not.toBeNull();
  });
});
