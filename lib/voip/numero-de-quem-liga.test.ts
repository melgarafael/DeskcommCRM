import { describe, expect, it } from "vitest";

import { lerNumeroDeQuemLiga, linhaEhBrasileira } from "./numero-de-quem-liga";

describe("lerNumeroDeQuemLiga em linha brasileira", () => {
  it.each([
    ["celular com DDD", "11999990000", "+5511999990000"],
    ["celular sem o nono dígito", "1199990000", "+5511999990000"],
    ["fixo com DDD", "1131350000", "+551131350000"],
    ["zero na frente", "011999990000", "+5511999990000"],
    ["zero e operadora", "01511999990000", "+5511999990000"],
    ["com pontuação", "(11) 99999-0000", "+5511999990000"],
    ["DDD 55, que não é DDI", "55999990000", "+5555999990000"],
  ])("sem DDI — %s — ganha o 55 e guarda a leitura literal", (_caso, bruto, esperado) => {
    expect(lerNumeroDeQuemLiga(bruto, true)).toEqual({
      telefone: esperado,
      alternativa: `+${bruto.replace(/\D/g, "")}`,
      ddiPresumido: true,
    });
  });

  it.each([
    ["+ brasileiro", "+5511999990000", "+5511999990000"],
    ["55 sem +", "5511999990000", "+5511999990000"],
    ["+ estrangeiro", "+351912345678", "+351912345678"],
    // `+` nunca é reinterpretado, mesmo quando os dígitos caberiam no Brasil.
    ["+ que parece nacional", "+34912345678", "+34912345678"],
  ])("DDI já presente — %s — não é presumido", (_caso, bruto, esperado) => {
    expect(lerNumeroDeQuemLiga(bruto, true)).toEqual({
      telefone: esperado,
      alternativa: null,
      ddiPresumido: false,
    });
  });

  it("prefixo 00: o DDI veio escrito, e a grafia antiga (`+00…`) segue na busca", () => {
    expect(lerNumeroDeQuemLiga("00351912345678", true)).toEqual({
      telefone: "+351912345678",
      alternativa: "+00351912345678",
      ddiPresumido: false,
    });
  });

  it.each([
    ["EUA com o 1 (sem 9 na terceira posição)", "12125551234"],
    ["DDD que não existe", "20999990000"],
    ["ramal", "1001"],
    ["número local, sem DDD", "999990000"],
    ["0800", "08001234567"],
  ])("forma que não é brasileira — %s — fica como chegou", (_caso, bruto) => {
    expect(lerNumeroDeQuemLiga(bruto, true)).toEqual({
      telefone: `+${bruto}`,
      alternativa: null,
      ddiPresumido: false,
    });
  });

  it.each(["", "  ", "unknown", "anonymous"])("sem número (%j) devolve null", (bruto) => {
    expect(lerNumeroDeQuemLiga(bruto, true)).toBeNull();
  });
});

it("linha de outro país: nada é presumido", () => {
  expect(lerNumeroDeQuemLiga("11999990000", false)).toEqual({
    telefone: "+11999990000",
    alternativa: null,
    ddiPresumido: false,
  });
});

describe("linhaEhBrasileira", () => {
  it.each([
    ["+551131350000", true],
    ["551131350000", true],
    ["+351211234567", false],
    ["1131350000", null], // sem DDI: quem decide é o país da organização
    ["", null],
    [null, null],
  ])("%j → %j", (did, esperado) => {
    expect(linhaEhBrasileira(did)).toBe(esperado);
  });
});
