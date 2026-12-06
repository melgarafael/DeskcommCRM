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
