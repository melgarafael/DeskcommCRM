import { describe, expect, it } from "vitest";

import { assuntoDeResposta, assuntoSemPrefixo } from "./assunto-do-fio";

describe("assuntoSemPrefixo", () => {
  it("tira a marca de resposta do começo", () => {
    expect(assuntoSemPrefixo("Re: Proposta")).toBe("Proposta");
  });

  it("tira TODAS as marcas empilhadas — o caso real tem três", () => {
    expect(assuntoSemPrefixo("Re: Re: Proposta")).toBe("Proposta");
    expect(assuntoSemPrefixo("RES: ENC: Re: Proposta")).toBe("Proposta");
  });

  it("conhece as marcas dos clientes que o cliente final usa", () => {
    for (const marca of ["Re", "RES", "ENC", "FWD", "FW", "AW", "SV", "VS", "TR", "WG", "REF", "Antw"]) {
      expect(assuntoSemPrefixo(`${marca}: Proposta`)).toBe("Proposta");
    }
  });

  it("aceita o contador de reenvio do Outlook", () => {
    expect(assuntoSemPrefixo("Re[2]: Proposta")).toBe("Proposta");
    expect(assuntoSemPrefixo("Re(3): Proposta")).toBe("Proposta");
  });

  it("aceita espaço antes dos dois-pontos, que alguns clientes emitem", () => {
    expect(assuntoSemPrefixo("Re : Proposta")).toBe("Proposta");
  });

  it("não mexe em marca que aparece no meio do texto", () => {
    expect(assuntoSemPrefixo("Proposta Re: valores")).toBe("Proposta Re: valores");
  });

  it("deixa R: como está — é indistinguível de sigla, e errar aqui tira assunto legítimo", () => {
    expect(assuntoSemPrefixo("R: Proposta")).toBe("R: Proposta");
  });

  it("é idempotente", () => {
    const uma = assuntoSemPrefixo("RES: Proposta");
    expect(assuntoSemPrefixo(uma)).toBe(uma);
  });

  it("devolve vazio para entrada vazia, nula ou só de marcas", () => {
    expect(assuntoSemPrefixo("")).toBe("");
    expect(assuntoSemPrefixo(null)).toBe("");
    expect(assuntoSemPrefixo(undefined)).toBe("");
    expect(assuntoSemPrefixo("Re:")).toBe("");
    expect(assuntoSemPrefixo("Re: Re: ")).toBe("");
  });

  it("termina em assunto patológico, sem laço infinito", () => {
    const patologico = "Re: ".repeat(500) + "Proposta";
    const saida = assuntoSemPrefixo(patologico);
    // O laço tem teto (64 voltas): o resíduo fica, o processo não.
    expect(saida.endsWith("Proposta")).toBe(true);
    expect(saida.length).toBeLessThan(patologico.length);
  });

  it("tira as seis marcas de uma thread longa de verdade", () => {
    expect(assuntoSemPrefixo("Re: ".repeat(6) + "Proposta")).toBe("Proposta");
  });
});

describe("assuntoDeResposta", () => {
  it("põe exatamente um prefixo", () => {
    expect(assuntoDeResposta("Proposta")).toBe("Re: Proposta");
  });

  it("não empilha: o passo que já nasce com Re: continua com um só", () => {
    expect(assuntoDeResposta("Re: Proposta")).toBe("Re: Proposta");
    expect(assuntoDeResposta("Re: Re: Proposta")).toBe("Re: Proposta");
  });

  it("normaliza a marca estrangeira para Re:, que é o que o destinatário espera", () => {
    expect(assuntoDeResposta("ENC: Proposta")).toBe("Re: Proposta");
  });

  it("preserva espaço interno e apara as pontas", () => {
    expect(assuntoDeResposta("  Proposta   de  valor  ")).toBe("Re: Proposta   de  valor");
  });

  it("assunto vazio vira Re: — como o produto já fazia", () => {
    expect(assuntoDeResposta("")).toBe("Re:");
    expect(assuntoDeResposta(null)).toBe("Re:");
    expect(assuntoDeResposta("Re: ")).toBe("Re:");
  });

  it("não perde o assunto quando ele tem marca no meio", () => {
    expect(assuntoDeResposta("Proposta Re: valores")).toBe("Re: Proposta Re: valores");
  });
});
