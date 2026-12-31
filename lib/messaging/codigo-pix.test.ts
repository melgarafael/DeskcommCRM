import { describe, expect, it } from "vitest";

import { ehCodigoPix } from "./codigo-pix";

/**
 * O exemplo de Pix estático do Manual de Padrões para Iniciação do Pix, do Banco
 * Central (CRC `1D3D`). É o único vetor aqui que não saiu de conta nossa: se a
 * conferência do CRC errar o polinômio, o valor inicial ou o trecho somado, ele
 * deixa de ser reconhecido.
 */
const OFICIAL =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";

describe("ehCodigoPix", () => {
  it("reconhece o exemplo oficial do Banco Central", () => {
    expect(ehCodigoPix(OFICIAL)).toBe(true);
  });

  it("reconhece o código colado com espaço ou quebra de linha em volta", () => {
    expect(ehCodigoPix(`\n  ${OFICIAL} \n`)).toBe(true);
  });

  it("aceita os quatro dígitos do CRC em minúsculas", () => {
    expect(ehCodigoPix(OFICIAL.slice(0, -4) + "1d3d")).toBe(true);
  });

  it("recusa o código com um caractere trocado — o CRC deixa de conferir", () => {
    expect(ehCodigoPix(OFICIAL.replace("Fulano de Tal", "Fulano de Tao"))).toBe(false);
    expect(ehCodigoPix(OFICIAL.slice(0, -4) + "1D3E")).toBe(false);
  });

  it("recusa o código acompanhado de frase: aí a mensagem não é só o código", () => {
    expect(ehCodigoPix(`Segue o Pix: ${OFICIAL}`)).toBe(false);
    expect(ehCodigoPix(`${OFICIAL}\nQualquer dúvida me chama`)).toBe(false);
  });

  it("recusa texto comum, mesmo começando como um código", () => {
    expect(ehCodigoPix("000201 é o começo de todo código Pix")).toBe(false);
    expect(ehCodigoPix("Bom dia!")).toBe(false);
    expect(ehCodigoPix("")).toBe(false);
    expect(ehCodigoPix("   ")).toBe(false);
  });

  it("recusa texto longo demais sem percorrê-lo", () => {
    expect(ehCodigoPix("000201" + "9".repeat(5000) + "63041D3D")).toBe(false);
  });
});
