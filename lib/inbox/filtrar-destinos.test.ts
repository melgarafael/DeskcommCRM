import { describe, expect, it } from "vitest";

import { filtrarDestinos } from "./filtrar-destinos";

const DESTINOS = [
  { id: "1", rotulo: "João" },
  { id: "2", rotulo: "Maria Conceição" },
  { id: "3", rotulo: "5511999999999" },
  { id: "4", rotulo: "Sem nome" },
  { id: "5", rotulo: "Begoña Müller" },
  { id: "6", rotulo: "Øyvind Strauß" },
];

describe("busca de destino do encaminhamento", () => {
  it("acha João quando se digita joao (#4072)", () => {
    expect(filtrarDestinos(DESTINOS, "joao")).toEqual([{ id: "1", rotulo: "João" }]);
  });

  it("ignora a caixa dos dois lados", () => {
    expect(filtrarDestinos(DESTINOS, "JOAO")).toEqual([{ id: "1", rotulo: "João" }]);
    expect(filtrarDestinos(DESTINOS, "joão").map((d) => d.id)).toEqual(["1"]);
  });

  it("acha o nome acentuado digitado sem cedilha nem til", () => {
    expect(filtrarDestinos(DESTINOS, "conceicao").map((d) => d.id)).toEqual(["2"]);
    expect(filtrarDestinos(DESTINOS, "MARIA").map((d) => d.id)).toEqual(["2"]);
  });

  it("continua achando pelo telefone", () => {
    expect(filtrarDestinos(DESTINOS, "9999").map((d) => d.id)).toEqual(["3"]);
  });

  it("termo vazio devolve a lista inteira, na ordem recebida", () => {
    expect(filtrarDestinos(DESTINOS, "")).toBe(DESTINOS);
    expect(filtrarDestinos(DESTINOS, "   ")).toBe(DESTINOS);
  });

  it("devolve lista vazia quando nada casa", () => {
    expect(filtrarDestinos(DESTINOS, "zzz")).toEqual([]);
  });
});

describe("letras além do português", () => {
  it("ñ e ü caem para a letra base", () => {
    expect(filtrarDestinos(DESTINOS, "begona").map((d) => d.id)).toEqual(["5"]);
    expect(filtrarDestinos(DESTINOS, "muller").map((d) => d.id)).toEqual(["5"]);
  });

  it("ø e ß seguem a régua do banco (o NFD sozinho não as decompõe)", () => {
    expect(filtrarDestinos(DESTINOS, "oyvind").map((d) => d.id)).toEqual(["6"]);
    expect(filtrarDestinos(DESTINOS, "strauss").map((d) => d.id)).toEqual(["6"]);
    expect(filtrarDestinos(DESTINOS, "Øyvind").map((d) => d.id)).toEqual(["6"]);
  });
});

describe("phone lookup for named forwarding destinations", () => {
  const clientes = [
    { id: "1", rotulo: "Maria Silva", telefone: "+551187654321" },
    { id: "2", rotulo: "Maria Silva", telefone: "+5511987658765" },
    { id: "3", rotulo: "Maria Silva" },
  ];

  it.each(["4321", "(11) 98765-4321", "+55 (11) 8765-4321"])(
    "matches the stored or displayed number for %s",
    (query) => {
      expect(filtrarDestinos(clientes, query)).toEqual([clientes[0]]);
    },
  );

  it.each(["customer 4321", "321", "---"])("keeps %s out of phone matches", (query) => {
    expect(filtrarDestinos(clientes, query)).toEqual([]);
  });
});
