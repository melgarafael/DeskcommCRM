import { describe, expect, it } from "vitest";

import { chunkText } from "./chunker";

/**
 * O chunker separa parágrafos em linha em branco e só subdivide o parágrafo
 * maior que `maxChars`, cortando em ponto final. Dois furos medidos com um
 * `.md` real de 591 mil caracteres, salvo no Windows:
 *
 *   1. Com CRLF, `\n\n` nunca aparece (`\r\n\r\n`): o documento inteiro virava
 *      UM parágrafo, cortado só nos pontos finais — 357 trechos sem respeitar
 *      nenhuma seção.
 *   2. Um trecho sem ponto final (lista com `;`, por exemplo) não tinha corte
 *      nenhum: saiu um trecho de 55.410 caracteres e o embedding recusou o
 *      lote inteiro ("maximum input length is 8192 tokens").
 */

const LF = [
  "# Catálogo",
  "Instruções gerais para o atendimento.",
  "",
  "## Curso A",
  "- Valor: R$ 100,00",
  "- Duração: 6 meses",
  "",
  "## Curso B",
  "- Valor: R$ 200,00",
].join("\n");

describe("chunkText — quebra de linha do Windows (CRLF)", () => {
  it("divide um texto CRLF exatamente como o mesmo texto em LF", () => {
    const crlf = LF.replace(/\n/g, "\r\n");
    expect(chunkText(crlf, { maxChars: 60, overlapChars: 10 })).toEqual(
      chunkText(LF, { maxChars: 60, overlapChars: 10 }),
    );
  });

  it("separa os parágrafos de um texto CRLF e não deixa \\r nos trechos", () => {
    const trechos = chunkText("Primeiro.\r\n\r\nSegundo.\r\n\r\nTerceiro.");
    expect(trechos).toHaveLength(3);
    expect(trechos[2]?.endsWith("\nTerceiro.")).toBe(true);
    for (const t of trechos) expect(t).not.toContain("\r");
  });
});

describe("chunkText — nenhum trecho passa do tamanho pedido", () => {
  const maxChars = 1600;
  const overlapChars = 200;
  // ~40 mil caracteres sem nenhum ". ": o caso da lista separada por ";".
  const semPontoFinal = Array.from({ length: 1500 }, (_, i) => `disciplina ${i} (60h)`).join("; ");

  it("corta um parágrafo sem ponto final em pedaços que cabem no limite", () => {
    const trechos = chunkText(semPontoFinal, { maxChars, overlapChars });
    expect(trechos.length).toBeGreaterThan(20);
    for (const t of trechos) expect(t.length).toBeLessThanOrEqual(maxChars + overlapChars + 1);
  });

  it("não perde nem embaralha texto ao cortar", () => {
    const trechos = chunkText(semPontoFinal, { maxChars, overlapChars });
    // Sem a sobreposição (o começo de cada trecho até o "\n" que o chunker põe
    // depois dela; o texto não tem outra quebra de linha), os trechos recompõem
    // o texto original, palavra por palavra e na ordem.
    const semSobreposicao = trechos.map((t, i) => (i === 0 ? t : t.slice(t.indexOf("\n") + 1)));
    expect(semSobreposicao.join(" ").split(/\s+/)).toEqual(semPontoFinal.split(/\s+/));
  });

  it("corta até palavra maior que o limite (sem espaço nenhum)", () => {
    const trechos = chunkText("x".repeat(5000), { maxChars: 1000, overlapChars });
    expect(trechos).toHaveLength(5);
    for (const t of trechos) expect(t.length).toBeLessThanOrEqual(1000 + overlapChars + 1);
  });
});
