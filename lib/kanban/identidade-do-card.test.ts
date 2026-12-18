import { describe, expect, it } from "vitest";

import { identidadeDoCard, textoDaIdentidade } from "./identidade-do-card";

describe("identidadeDoCard — quem é o cliente, sem repetir o título", () => {
  it("⭐ título = nome do contato: sobra só a empresa", () => {
    expect(identidadeDoCard("Ana Souza", "ACME", "Ana Souza")).toEqual({ empresa: "ACME", contato: null });
  });

  it("título = nome do contato e sem empresa: nada sobra (o card fica como sempre foi)", () => {
    expect(identidadeDoCard("Ana Souza", null, "Ana Souza")).toBeNull();
  });

  it("título contém a empresa: sobra só o contato", () => {
    expect(identidadeDoCard("ACME — renovação", "ACME", "Ana Souza")).toEqual({ empresa: null, contato: "Ana Souza" });
  });

  it("contato igual à empresa (prospecção) aparece uma vez só, como empresa", () => {
    expect(identidadeDoCard("CA2316 visita", "ACME Ltda", "ACME Ltda")).toEqual({
      empresa: "ACME Ltda",
      contato: null,
    });
  });

  it("empresa e contato aparecem, empresa primeiro, quando o título não diz nenhum", () => {
    const i = identidadeDoCard("CA2316 visita", "ACME", "Ana Souza");
    expect(i).toEqual({ empresa: "ACME", contato: "Ana Souza" });
    expect(textoDaIdentidade(i)).toBe("ACME · Ana Souza");
  });

  it("ignora acento, caixa e pontuação na comparação", () => {
    expect(identidadeDoCard("joao: visita", null, "JOÃO")).toBeNull();
  });

  it("⭐ 'Ana' no título NÃO esconde 'Ana Souza' (o título não tem o nome inteiro)", () => {
    expect(identidadeDoCard("Ana — proposta", null, "Ana Souza")).toEqual({ empresa: null, contato: "Ana Souza" });
  });

  it("'Ana Souza Silva' no título esconde 'Ana Souza'", () => {
    expect(identidadeDoCard("Ana Souza Silva", null, "Ana Souza")).toBeNull();
  });

  it("palavra inteira: 'Ana' não está em 'Mariana'", () => {
    expect(identidadeDoCard("Mariana", null, "Ana")).toEqual({ empresa: null, contato: "Ana" });
  });

  it("tudo vazio → null", () => {
    expect(identidadeDoCard("Qualquer", undefined, undefined)).toBeNull();
    expect(identidadeDoCard("Qualquer", "  ", "")).toBeNull();
    expect(textoDaIdentidade(null)).toBe("");
  });
});
