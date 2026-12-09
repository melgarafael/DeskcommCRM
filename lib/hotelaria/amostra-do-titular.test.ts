import { describe, expect, it } from "vitest";

import { amostraMencionaTitular } from "@/lib/hotelaria/amostra-do-titular";

const TITULAR = { emails: ["Pessoa@Sintetica.test"], telefones: ["+5531998966398"] };

describe("a amostra do PMS só entra na cópia do titular quando ele está nela", () => {
  it("o e-mail dele, em qualquer caixa e em qualquer profundidade, casa", () => {
    expect(amostraMencionaTitular({ reserva: { hospede: { contato: ["pessoa@sintetica.test"] } } }, TITULAR)).toBe(true);
  });

  it("o telefone dele casa com DDI, sem DDI, sem o nono dígito e formatado", () => {
    for (const tel of ["+55 31 99896-6398", "(31) 99896-6398", "553198966398", "3198966398", 5531998966398]) {
      expect(amostraMencionaTitular({ guest: { phone: tel } }, TITULAR), String(tel)).toBe(true);
    }
  });

  it("o telefone dele dentro de um texto que tem outros números também casa", () => {
    // Observação livre e campo com dois telefones: comum em PMS. Somar todos os
    // dígitos do campo num número só fazia estes passarem calados.
    for (const texto of [
      "Reserva 4471: ligar para (31) 99896-6398 antes das 14h",
      "+55 31 3222-1100 / +55 31 99896-6398",
    ]) {
      expect(amostraMencionaTitular({ guest: { notes: texto } }, TITULAR), texto).toBe(true);
    }
  });

  it("um texto com números de OUTRA pessoa não casa por juntar pedaços", () => {
    expect(amostraMencionaTitular({ notes: "quarto 31, tel (31) 98888-7777, total 99896-6398" }, TITULAR)).toBe(false);
  });

  it("a amostra de OUTRO hóspede não casa: nem e-mail, nem telefone, nem fim de número curto", () => {
    expect(amostraMencionaTitular({ guest: { email: "outra@pessoa.test", phone: "+5531988887777" } }, TITULAR)).toBe(false);
    // 8 dígitos batem com o fim do telefone dele, mas sem DDD não identificam ninguém.
    expect(amostraMencionaTitular({ guest: { phone: "96398" }, total: 98966398 }, TITULAR)).toBe(false);
  });

  it("titular sem e-mail nem telefone nunca casa (nada para comparar)", () => {
    expect(amostraMencionaTitular({ a: "qualquer coisa" }, { emails: [], telefones: [] })).toBe(false);
  });

  it("amostra vazia ou nula não casa", () => {
    expect(amostraMencionaTitular(null, TITULAR)).toBe(false);
    expect(amostraMencionaTitular({}, TITULAR)).toBe(false);
  });
});
