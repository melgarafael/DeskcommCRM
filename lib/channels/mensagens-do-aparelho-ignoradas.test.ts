import { describe, expect, it } from "vitest";

import {
  CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS,
  MAX_ENTRADAS_IGNORADAS,
  lerMensagensDoAparelhoIgnoradas,
  mensagemDoAparelhoIgnorada,
  mensagensDoAparelhoIgnoradasUpdateSchema,
  normalizarParaCasar,
  type EntradaIgnorada,
} from "./mensagens-do-aparelho-ignoradas";

// O texto REAL que o sistema antigo do cliente manda: muitos espaços e linhas em branco.
const AVISO_REAL =
  "Olá,  \n\n\nMuito prazer ter você aqui!\n\n  Acabamos de receber seu contato e em breve um de nossos\ncolaboradores iniciará seu atendimento.\n\nObrigado";

const contem = (texto: string): EntradaIgnorada => ({ texto, modo: "contem" });

describe("casamento — modo `contem`", () => {
  it("casa o aviso real mesmo com espaços e quebras de linha espalhados", () => {
    expect(mensagemDoAparelhoIgnorada([contem("Acabamos de receber seu contato")], AVISO_REAL)).toBe(true);
  });

  it("não diferencia maiúsculas de minúsculas, no texto nem na entrada", () => {
    expect(mensagemDoAparelhoIgnorada([contem("ACABAMOS DE RECEBER SEU CONTATO")], AVISO_REAL)).toBe(true);
    expect(mensagemDoAparelhoIgnorada([contem("acabamos de receber seu contato")], "ACABAMOS  DE\nRECEBER SEU CONTATO")).toBe(true);
  });

  it("a entrada com quebra de linha casa o texto com espaço, e vice-versa", () => {
    expect(mensagemDoAparelhoIgnorada([contem("seu contato\ne em breve")], "seu contato e em breve")).toBe(true);
  });

  it("mensagem de atendente que NÃO contém o trecho não é ignorada (continua silenciando a IA)", () => {
    expect(mensagemDoAparelhoIgnorada([contem("Acabamos de receber seu contato")], "Oi! Já vou te passar o orçamento.")).toBe(false);
  });

  it("limitação aceita: pessoa que digita o trecho também é ignorada", () => {
    expect(
      mensagemDoAparelhoIgnorada([contem("Acabamos de receber seu contato")], "Acabamos de receber seu contato, vou te ligar."),
    ).toBe(true);
  });

  it("lista vazia, corpo vazio ou nulo nunca ignoram", () => {
    expect(mensagemDoAparelhoIgnorada([], AVISO_REAL)).toBe(false);
    expect(mensagemDoAparelhoIgnorada([contem("x")], "")).toBe(false);
    expect(mensagemDoAparelhoIgnorada([contem("x")], null)).toBe(false);
    expect(mensagemDoAparelhoIgnorada([contem("x")], undefined)).toBe(false);
  });

  it("entrada só de espaços não casa tudo", () => {
    expect(mensagemDoAparelhoIgnorada([{ texto: "   ", modo: "contem" }], "qualquer coisa")).toBe(false);
  });

  it("qualquer entrada da lista basta", () => {
    expect(mensagemDoAparelhoIgnorada([contem("outra coisa"), contem("receber seu contato")], AVISO_REAL)).toBe(true);
  });
});

describe("casamento — teto de comparação", () => {
  it("só olha o começo de um corpo enorme", () => {
    const enorme = `${"a".repeat(5000)} acabamos de receber seu contato`;
    expect(mensagemDoAparelhoIgnorada([contem("acabamos de receber seu contato")], enorme)).toBe(false);
  });
});

describe("schema de gravação", () => {
  it("modo padrão é `contem` e o texto é aparado", () => {
    const r = mensagensDoAparelhoIgnoradasUpdateSchema.parse({ ignorar: [{ texto: "  Acabamos de receber seu contato " }] });
    expect(r.ignorar).toEqual([{ texto: "Acabamos de receber seu contato", modo: "contem" }]);
  });

  it("lista vazia é válida (desliga)", () => {
    expect(mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ ignorar: [] }).success).toBe(true);
  });

  it("recusa texto vazio, modo desconhecido, chave desconhecida e mais de 20 entradas", () => {
    expect(mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ ignorar: [{ texto: "  " }] }).success).toBe(false);
    expect(mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ ignorar: [{ texto: "x", modo: "glob" }] }).success).toBe(false);
    expect(mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ ignorar: [{ texto: "x", extra: 1 }] }).success).toBe(false);
    expect(mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ outra: 1, ignorar: [] }).success).toBe(false);
    const muitas = Array.from({ length: MAX_ENTRADAS_IGNORADAS + 1 }, (_, i) => ({ texto: `t${i}` }));
    expect(mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ ignorar: muitas }).success).toBe(false);
  });

  it("recusa o modo `regex`: nesta entrega só existe `contem`", () => {
    expect(mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ ignorar: [{ texto: "^olá", modo: "regex" }] }).success).toBe(false);
  });

  it("recusa entrada repetida (mesmo texto normalizado)", () => {
    const r = mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({
      ignorar: [{ texto: "Acabamos  de receber" }, { texto: "acabamos de receber" }],
    });
    expect(r.success).toBe(false);
  });
});

describe("lerMensagensDoAparelhoIgnoradas — leitor tolerante do metadata", () => {
  it("sem a chave, metadata nulo ou de forma errada: lista vazia", () => {
    expect(lerMensagensDoAparelhoIgnoradas(null)).toEqual([]);
    expect(lerMensagensDoAparelhoIgnoradas({})).toEqual([]);
    expect(lerMensagensDoAparelhoIgnoradas({ [CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS]: "texto" })).toEqual([]);
  });

  it("descarta a entrada ilegível e a de modo que a gravação recusa (ex.: `regex` gravada antes), e fica com o resto", () => {
    const lida = lerMensagensDoAparelhoIgnoradas({
      [CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS]: [
        { texto: "ok", modo: "contem" },
        { texto: 42 },
        { texto: "acabamos", modo: "regex" },
        null,
        { texto: "outro" },
      ],
    });
    expect(lida).toEqual([
      { texto: "ok", modo: "contem" },
      { texto: "outro", modo: "contem" },
    ]);
  });
});

describe("normalizarParaCasar", () => {
  it("junta espaços e quebras e baixa a caixa", () => {
    expect(normalizarParaCasar("  Olá,\n\n  MUNDO ")).toBe("olá, mundo");
  });
});
