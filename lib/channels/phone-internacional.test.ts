import { describe, expect, it } from "vitest";

import {
  normalizePhone,
  normalizePhoneBR,
  resolverPaisPadraoDoTelefone,
  type CodigoDoPais,
} from "@/lib/channels/phone-variants";
import {
  buscarPaises,
  exemploDeCelular,
  listarPaises,
  paisPorIso,
} from "@/lib/channels/phone-countries";

describe("normalizePhone — a tabela do pedido", () => {
  const casos: Array<[string, CodigoDoPais, string | null]> = [
    ["0981 123 456", "PY", "+595981123456"],
    ["981 123 456", "PY", "+595981123456"],
    ["595981123456", "PY", "+595981123456"],
    ["+595 981 123456", "BR", "+595981123456"],
    ["+595 981 123456", "PY", "+595981123456"],
    ["+595 981 123456", "US", "+595981123456"],
    ["00595981123456", "BR", "+595981123456"],
    ["00595981123456", "PT", "+595981123456"],
    ["(19) 99876-5432", "BR", "+5519998765432"],
    ["+1 (415) 555-1234", "BR", "+14155551234"],
    ["(415) 555-1234", "US", "+14155551234"],
    ["912 345 678", "PT", "+351912345678"],
    ["99876-5432", "BR", null],
    ["123", "BR", null],
    ["123", "PY", null],
    ["123", "US", null],
  ];
  it.each(casos)("%s (padrão %s) → %s", (entrada, pais, esperado) => {
    expect(normalizePhone(entrada, pais)).toBe(esperado);
  });

  it("vazio e não-string viram null", () => {
    expect(normalizePhone("", "PY")).toBeNull();
    expect(normalizePhone("   ", "PY")).toBeNull();
    expect(normalizePhone(undefined, "PY")).toBeNull();
    expect(normalizePhone(5981123456, "PY")).toBeNull();
  });

  it("o mesmo caminho serve para qualquer país — nada é do Paraguai", () => {
    expect(normalizePhone("0151 12345678", "DE")).toMatch(/^\+49/);
    expect(normalizePhone("0612345678", "FR")).toBe("+33612345678");
  });

  it("sem país informado, o padrão é o Brasil", () => {
    expect(normalizePhone("(19) 99876-5432")).toBe("+5519998765432");
  });
});

describe("normalizePhoneBR — o Brasil não regride", () => {
  it("é o alias de normalizePhone(raw, 'BR')", () => {
    for (const raw of [
      "(19) 99876-5432",
      "19998765432",
      "1998765432",
      "5519998765432",
      "551998765432",
      "+5519998765432",
      "+14155551234",
      "99876-5432",
      "0981123456",
      "595981123456",
      "123",
      "",
    ]) {
      expect(normalizePhoneBR(raw)).toBe(normalizePhone(raw, "BR"));
    }
  });

  it("mantém o nono dígito e os ramos históricos", () => {
    expect(normalizePhoneBR("(32) 8479-3302")).toBe("+5532984793302"); // 10 dígitos de celular antigo
    expect(normalizePhoneBR("5532984793302")).toBe("+5532984793302");
    expect(normalizePhoneBR("553284793302")).toBe("+5532984793302"); // 12 dígitos com 55
    expect(normalizePhoneBR("4155551234567")).toBeNull(); // 13 dígitos que não começam com 55
  });

  it("mantém o limite de 8 a 15 dígitos do '+'", () => {
    expect(normalizePhoneBR("+1234567")).toBeNull();
    expect(normalizePhoneBR("+12345678")).toBe("+12345678");
    expect(normalizePhoneBR("+1234567890123456")).toBeNull();
  });
});

describe("resolverPaisPadraoDoTelefone", () => {
  it("o primeiro candidato válido vence", () => {
    expect(resolverPaisPadraoDoTelefone("py", "US")).toBe("PY");
    expect(resolverPaisPadraoDoTelefone(null, undefined, "PT")).toBe("PT");
  });
  it("candidato vazio ou desconhecido é pulado, e o fim da fila é BR", () => {
    expect(resolverPaisPadraoDoTelefone("", "ZZ", "PY")).toBe("PY");
    expect(resolverPaisPadraoDoTelefone(null, undefined, "xx")).toBe("BR");
    expect(resolverPaisPadraoDoTelefone()).toBe("BR");
  });
});

describe("lista de países", () => {
  it("padrão da organização primeiro, depois BR e PY, depois o resto em ordem alfabética", () => {
    const lista = listarPaises("pt-BR", "PT");
    expect(lista.slice(0, 3).map((p) => p.iso)).toEqual(["PT", "BR", "PY"]);
    const resto = lista.slice(3).map((p) => p.nome);
    expect(resto).toEqual([...resto].sort((a, b) => a.localeCompare(b, "pt-BR")));
  });

  it("sem repetir quando o padrão já é um dos fixados", () => {
    const lista = listarPaises("pt-BR", "BR");
    expect(lista.slice(0, 2).map((p) => p.iso)).toEqual(["BR", "PY"]);
    expect(new Set(lista.map((p) => p.iso)).size).toBe(lista.length);
  });

  it("traz todos os países da biblioteca, com nome no idioma da interface", () => {
    const lista = listarPaises("pt-BR");
    expect(lista.length).toBeGreaterThan(200);
    expect(paisPorIso("PY")).toMatchObject({ iso: "PY", ddi: "595", nome: "Paraguai" });
    expect(paisPorIso("py", "es")?.nome).toBe("Paraguay");
  });

  it("busca por nome, ISO e DDI (com ou sem '+')", () => {
    const lista = listarPaises("pt-BR");
    expect(buscarPaises(lista, "595").map((p) => p.iso)).toContain("PY");
    expect(buscarPaises(lista, "+595").map((p) => p.iso)).toContain("PY");
    expect(buscarPaises(lista, "paraguai")[0]?.iso).toBe("PY");
    expect(buscarPaises(lista, "PY").map((p) => p.iso)).toContain("PY");
    expect(buscarPaises(lista, "  ").length).toBe(lista.length);
    expect(buscarPaises(lista, "zzzzzz")).toEqual([]);
  });

  it("a busca ignora acento", () => {
    const lista = listarPaises("pt-BR");
    expect(buscarPaises(lista, "japao").map((p) => p.iso)).toContain("JP");
  });

  it("dá exemplo de celular por país", () => {
    expect(exemploDeCelular("PY")).toMatch(/\d/);
    expect(exemploDeCelular("BR")).toMatch(/\d/);
  });
});
