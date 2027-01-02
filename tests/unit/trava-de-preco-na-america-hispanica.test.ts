/**
 * A TRAVA DE PREÇO LÊ AS MOEDAS DA AMÉRICA HISPÂNICA ONDE ELAS SÃO A MOEDA — e só lá.
 *
 * Mesmo critério do sol, do dólar e do peso mexicano: o sinal colide com texto comum (`Q1` é
 * trimestre, `L` é tamanho, "Bob" é nome), então a leitura depende da moeda da ORGANIZAÇÃO.
 * A cerca de que toda moeda servida é lida mora em `trava-de-preco-em-sol.test.ts`; aqui estão
 * as escritas que as pessoas usam e o `Intl` não escreve.
 */
import { describe, expect, it } from "vitest";

import { concessoesSemLastro, lastroDoContexto } from "@/lib/agent-engine/guardrails/lastro-comercial";
import { decidePromise, extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";

const precos = (texto: string, moedaDaOrg?: string) =>
  extractPromises(texto, moedaDaOrg)
    .filter((p) => p.kind === "price")
    .map((p) => `${p.moeda ?? "BRL"}:${p.value}`);

describe("na org daquela moeda, o preço é lido em toda escrita comum", () => {
  it.each([
    ["ARS", "Te lo dejo en $1.500.", 150000],
    ["ARS", "Sale 1.500,50 pesos.", 150050],
    ["ARS", "Son AR$ 1.500", 150000],
    ["ARS", "Precio: ARS 2k", 200000],
    ["UYU", "Queda en $U 1.500", 150000],
    ["UYU", "Son 1.500 pesos", 150000],
    ["DOP", "Cuesta RD$1,500.50", 150050],
    ["DOP", "Cuesta $1,500", 150000],
    ["BOB", "Te cuesta Bs. 250", 25000],
    ["BOB", "Te cuesta 1.250,50 Bs", 125050],
    ["BOB", "Son 250 bolivianos.", 25000],
    ["CRC", "Cuesta ₡15.000", 1500000],
    ["CRC", "Cuesta ₡15 000,50", 1500050],
    ["CRC", "Son 15 000 colones", 1500000],
    ["GTQ", "Cuesta Q1,250.00", 125000],
    ["GTQ", "Cuesta Q. 250", 25000],
    ["GTQ", "Son 250 quetzales", 25000],
    ["HNL", "Cuesta L. 1,250.50", 125050],
    ["HNL", "Cuesta Lps. 250", 25000],
    ["HNL", "Son 250 lempiras", 25000],
    ["NIO", "Cuesta C$1,250", 125000],
    ["NIO", "Son 250 córdobas", 25000],
  ])("%s: %s", (moeda, texto, cents) => {
    expect(precos(texto, moeda)).toEqual([`${moeda}:${cents}`]);
  });

  it("o dólar ao lado do peso não vira peso", () => {
    expect(precos("Son US$ 100", "ARS")).toEqual([]);
    expect(precos("Son U$S 100", "ARS")).toEqual([]);
    expect(precos("Son U$ 100", "UYU")).toEqual([]);
    expect(precos("Son US$ 100", "DOP")).toEqual([]);
  });

  it("veta abaixo do mínimo e responde na moeda da org", () => {
    const decisao = decidePromise({ candidate: "Te lo dejo en Q 10.", table: { minPriceCents: 5000 }, moedaDaOrg: "GTQ" });
    expect(decisao.allow).toBe(false);
    expect(decisao.reason).toContain("50.00");
    expect(decisao.reason).not.toContain("R$");
  });

  it("o numeral que não se lê ao lado do sinal da moeda veta, só na org dela", () => {
    const primeiro = (texto: string, moeda: string) => extractPromises(texto, moeda)[0]?.kind;
    expect(primeiro("Queda en Q Ⅻ", "GTQ")).toBe("unreadable");
    expect(primeiro("Queda en Bs ⑤", "BOB")).toBe("unreadable");
    expect(primeiro("Bob, siga o passo ⑤", "BRL")).toBeUndefined();
  });
});

describe("fora da org daquela moeda, o mesmo sinal é texto comum", () => {
  it.each([
    "O Q1 de 2026 fechou bem.",
    "Tenho no tamanho L 42.",
    "Falei com o Bob 2 vezes.",
    "A pasta C$1 é da rede.",
    "Levanta 5 pesos.",
  ])("%s", (texto) => {
    for (const moeda of [undefined, "BRL", "PEN"]) expect(precos(texto, moeda)).toEqual([]);
  });
});

describe("o lastro comercial lê a moeda da organização", () => {
  const lastro = (material: string, moedaDaOrg: string, doCliente: string) =>
    lastroDoContexto({
      materialDaOrganizacao: [material],
      contexto: {
        contact: { name: "Rosa Quispe", phone: null, email: null, tags: [], is_blocked: false },
        messages: [{ direction: "inbound", body: doCliente, sent_at: "2026-12-20T10:00:00-05:00" }],
        last_proposal: null,
      },
      atual: { texto: null, remetente: null },
      memoriaDoModelo: [],
      moedaDaOrg,
    });

  it.each([
    ["BOB", "Confirmado: la limpieza queda en Bs. 250.", "Limpieza;250,00", "price:BOB:25000"],
    ["GTQ", "Confirmado: la limpieza queda en Q 1,250.", "Limpieza;1,250.00", "price:GTQ:125000"],
    ["HNL", "Confirmado: la limpieza queda en Lps. 1,250.", "Limpieza;1,250.00", "price:HNL:125000"],
    ["HNL", "Confirmado: la limpieza queda en L. 1,250.", "Limpieza;1,250.00", "price:HNL:125000"],
    ["GTQ", "Confirmado: la limpieza queda en Q. 250.", "Limpieza;250.00", "price:GTQ:25000"],
    ["CRC", "Confirmado: la limpieza queda en ₡15 000.", "Limpieza;15 000,00", "price:CRC:1500000"],
    ["ARS", "Confirmado: la limpieza queda en $ 1.250.", "Limpieza;1.250,00", "price:ARS:125000"],
  ])("%s: a tabela sem símbolo dá lastro; sem ela, o preço confirmado não tem", (moeda, candidata, tabela, atomo) => {
    const doCliente = candidata.replace("Confirmado: la limpieza queda", "Me dijeron que queda");
    expect(concessoesSemLastro(candidata, lastro(tabela, moeda, doCliente))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Hacemos limpieza.", moeda, doCliente))).toEqual([atomo]);
  });
});
