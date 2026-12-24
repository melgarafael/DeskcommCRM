/**
 * O telefone do visitante no chat do site (`public/webchat-janela.js`).
 *
 * Numa empresa do Brasil, quase todo mundo digita `(11) 99999-0001`. A janela pedia o + e o código
 * do país, e com o campo obrigatório a conversa não começava.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const CAMINHO = resolve(process.cwd(), "public/webchat-janela.js");
const modulo = createRequire(CAMINHO)(CAMINHO) as {
  mascararTelefoneBR: (texto: string) => string;
  validarColeta: (
    valores: Record<string, string>,
    coleta: Record<string, string>,
    pais?: string | null,
  ) => { ok: boolean; erros: Record<string, string>; contato: { telefone?: string } | null };
};
const COLETA = { nome: "oculto", telefone: "obrigatorio", email: "oculto" };
const validar = (telefone: string, pais: string | null = "BR") =>
  modulo.validarColeta({ telefone }, COLETA, pais);

describe("telefone com o país Brasil", () => {
  it.each([
    ["(11) 99999-0001", "+5511999990001"],
    ["11999990001", "+5511999990001"],
    ["011 99999-0001", "+5511999990001"],
    ["55 11 99999-0001", "+5511999990001"],
    ["+55 11 99999-0001", "+5511999990001"],
    ["(11) 3333-4444", "+551133334444"],
    // DDD 55 (Santa Maria, RS): onze dígitos, o 55 é o DDD e não o país.
    ["(55) 99999-0001", "+5555999990001"],
    ["+351 912 345 678", "+351912345678"],
  ])("%s vira %s", (digitado, esperado) => {
    expect(validar(digitado)).toMatchObject({ ok: true, contato: { telefone: esperado } });
  });

  it.each([
    "99999-0001",
    "(11) 9999-000",
    "(11) 9999-0001",
    "(01) 99999-0001",
    "abc",
    "11 99999 00012",
  ])("%s é recusado com a frase do DDD", (digitado) => {
    const r = validar(digitado);
    expect(r.ok).toBe(false);
    expect(r.erros.telefone).toContain("DDD");
  });

  it("sem país, nenhum DDI é inventado", () => {
    expect(validar("(11) 99999-0001", null).erros.telefone).toContain("código do país");
  });
});

describe("mascararTelefoneBR", () => {
  it.each([
    ["1", "1"],
    ["119", "(11) 9"],
    ["1133334444", "(11) 3333-4444"],
    ["11999990001", "(11) 99999-0001"],
    ["5511999990001", "(11) 99999-0001"],
    ["+351 912", "+351 912"],
    ["", ""],
  ])("%j aparece como %j", (digitado, esperado) => {
    expect(modulo.mascararTelefoneBR(digitado)).toBe(esperado);
  });

  it("digitar tecla a tecla chega ao mesmo lugar que colar", () => {
    const digitado = [..."11999990001"].reduce(
      (campo, d) => modulo.mascararTelefoneBR(campo + d),
      "",
    );
    expect(digitado).toBe("(11) 99999-0001");
  });
});
