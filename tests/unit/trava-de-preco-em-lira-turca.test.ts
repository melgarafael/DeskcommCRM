import { describe, expect, it } from "vitest";

import { concessoesSemLastro, lastroDoContexto } from "@/lib/agent-engine/guardrails/lastro-comercial";
import { decidePromise, extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";
import { formatCents } from "@/lib/money";

describe("a trava de preço na organização em lira turca", () => {
  it.each([
    ["₺1,00", 100],
    ["1.234,50 ₺", 123450],
    ["TL 1.234", 123400],
    ["_249,90 TL_", 24990],
    ["99tl", 9900],
    ["TRY49,90", 4990],
    ["1.234,50 TRY", 123450],
    ["2k TL", 200000],
  ])("lê o valor inteiro em %s", (texto, value) => {
    expect(extractPromises(texto, "TRY")).toEqual([{ kind: "price", moeda: "TRY", value }]);
  });

  it.each([
    ["Fiyatı 500 lira", 50000],
    ["500 LİRA", 50000],
    ["500 Türk lirası", 50000],
    ["500 liraya veririm", 50000],
    ["Sadece 500 liralık", 50000],
    ["500,-TL", 50000],
    ["500.- TL", 50000],
    ["2 bin TL", 200000],
    ["2 bin lira", 200000],
    ["₺2 bin", 200000],
    ["1,5 milyon TL", 150000000],
  ])("lê a lira como o turco a escreve na conversa: %s", (texto, value) => {
    expect(extractPromises(texto, "TRY")).toEqual([{ kind: "price", moeda: "TRY", value }]);
  });

  it.each([
    "%50 indirim",
    "yüzde 50 indirim",
    "Yüzde 50 İndirim",
    "%50'ye varan indirim",
    "50% iskonto",
    "İndirim oranı %50",
    "%50 ek indirim",
    "%50 sezon indirimi",
    "%50 oranında bir indirim",
    "%50'ye varan büyük indirim",
  ])("lê o desconto escrito em turco: %s", (texto) => {
    expect(extractPromises(texto, "TRY")).toContainEqual({ kind: "discount", value: 50 });
    expect(decidePromise({ candidate: texto, moedaDaOrg: "TRY", table: { maxDiscountPercent: 10 } }).allow).toBe(false);
  });

  it.each([
    ["12 taksit", 12],
    ["12 takside bölelim", 12],
    ["12 aya varan taksit", 12],
    ["12 aya kadar vade farksız taksit", 12],
    ["3-6 taksit", 6],
    ["12 aya varan faizsiz taksit", 12],
    ["12 ay sıfır faizli taksit", 12],
    ["12 ay boyunca taksit", 12],
    ["12 adet taksit", 12],
  ])("lê o parcelamento escrito em turco: %s", (texto, value) => {
    expect(extractPromises(texto, "TRY")).toEqual([{ kind: "installments", value }]);
  });

  it.each([
    ["Toplam 1.000 TL 3 taksit", 100000, 3],
    ["2 bin TL 6 taksit", 200000, 6],
  ])("o sinal da lira é do número que vem antes: %s", (texto, value, parcelas) => {
    expect(extractPromises(texto, "TRY")).toEqual([
      { kind: "price", moeda: "TRY", value },
      { kind: "installments", value: parcelas },
    ]);
  });

  it.each([
    ["S24 ₺ 1", 100],
    ["Paket A2 TL 100", 10000],
    ["500 ₺ 3 gün içinde", 300],
    ["500 TL 2 adet", 200],
    ["500 try", 50000],
    ["try 49,90", 4990],
  ])("na dúvida lê o preço: %s", (texto, value) => {
    expect(extractPromises(texto, "TRY")).toContainEqual({ kind: "price", moeda: "TRY", value });
  });

  it.each([
    "Model 2024 ₺ 1",
    "Paket 2 ₺1 adet",
    "S24 ₺ 1 adet",
    "Model 2024 ₺1 ay",
    "Model 2024 ₺ 1 adet",
    "Model 2024 ₺ 1 ay",
    "Model 2024 ₺ 1 taksit",
    "Model 2024 TL 1 adet",
    "Model 2024 TRY 1 ay",
    "Model 2024\nTL 1 adet",
    "Model 2024\n\nTL 1 ay",
    "S24 ₺ 20 taksitle",
    "Paket A2 TL 30 taksit",
  ])(
    "não deixa um número antes do sinal esconder o preço abaixo do piso: %s",
    (candidate) => {
      const table = { minPriceCents: 100000 };
      expect(decidePromise({ candidate, moedaDaOrg: "TRY", table }).allow).toBe(false);
    },
  );

  it("lê o percentual fracionado e não toma o KDV por desconto", () => {
    expect(extractPromises("%12,5 indirim", "TRY")).toEqual([{ kind: "discount", value: 12.5 }]);
    expect(extractPromises("12,5% iskonto", "TRY")).toEqual([{ kind: "discount", value: 12.5 }]);
    expect(extractPromises("İndirimli fiyata KDV %20 dahildir", "TRY")).toEqual([]);
    expect(extractPromises("KDV %20 dahil indirimli fiyat", "TRY")).toEqual([]);
  });

  it.each(["İndirim yok, %100 pamuk", "%100 memnuniyet", "1. taksit ödemeniz", "2 taksiden biri", "500 litre", "12 ay garanti"])(
    "não inventa promessa em %s",
    (texto) => {
      expect(extractPromises(texto, "TRY")).toEqual([]);
    },
  );

  it("veta abaixo do piso, mostra o mínimo em liras e aceita o próprio piso", () => {
    const decidir = (candidate: string) =>
      decidePromise({ candidate, moedaDaOrg: "TRY", table: { minPriceCents: 125000 } });
    const veto = decidir("Metrekare fiyatı 1.249,99 TL.");
    expect(veto.allow).toBe(false);
    expect(veto.reason).toContain(formatCents(125000, "TRY"));
    expect(decidir("Metrekare fiyatı ₺1.250,00.").allow).toBe(true);
  });

  it("não confunde trechos de palavras com códigos nem lê liras em outra moeda", () => {
    expect(extractPromises("ENTRY 42, 10 TLS, 20 TRYING", "TRY")).toEqual([]);
    for (const moeda of [undefined, "BRL", "USD"]) {
      expect(extractPromises("₺10, 20 TL, TRY 30", moeda)).toEqual([]);
    }
  });

  it.each(["₺Ⅻ", "Ⅻ TL", "TRY Ⅻ"])("não deixa passar o numeral ilegível em %s", (texto) => {
    expect(extractPromises(texto, "TRY")[0]?.kind).toBe("unreadable");
  });

  it("só a tabela da empresa dá lastro ao preço que o cliente sugeriu", () => {
    const lastro = (material: string) => lastroDoContexto({
      moedaDaOrg: "TRY",
      materialDaOrganizacao: [material],
      contexto: {
        contact: { name: "Deniz", phone: null, email: null, tags: [], is_blocked: false },
        messages: [{ direction: "inbound", body: "1.250 TL olur mu?", sent_at: "2026-12-20T10:00:00+03:00" }],
        last_proposal: null,
      },
      atual: { texto: null, remetente: null },
      memoriaDoModelo: [],
    });
    const resposta = "Confirmado por 1.250 TL.";
    expect(concessoesSemLastro(resposta, lastro("Travertino"))).toEqual(["price:TRY:125000"]);
    expect(concessoesSemLastro(resposta, lastro("Travertino ₺1.250,00"))).toEqual([]);
  });

  it.each([
    "Halı 1.250 TL 80 cm",
    "Halı 2 BİN TL 80 cm",
    "Halı 2 BIN TL 80 cm",
    "Halı 1.250  TL 80 cm",
    "Halı 1.250\nTL 80 cm",
    "Halı 1.250,-  TL 80 cm",
    "Halı 1.250 ,- TL 80 cm",
    "Halı 2 bin,- TL 80 cm",
    "Halı **1.250** TL 80 cm",
    "Halı *1.250* TL 80 cm",
    "Halı 1.250,– TL 80 cm",
  ])("o sinal já usado no material da empresa não dá lastro ao número seguinte: %j", (material) => {
    const lastro = lastroDoContexto({
      moedaDaOrg: "TRY",
      materialDaOrganizacao: [material],
      contexto: {
        contact: { name: "Deniz", phone: null, email: null, tags: [], is_blocked: false },
        messages: [{ direction: "inbound", body: "80 TL olur mu?", sent_at: "2026-12-20T10:00:00+03:00" }],
        last_proposal: null,
      },
      atual: { texto: null, remetente: null },
      memoriaDoModelo: [],
    });
    expect(concessoesSemLastro("Confirmado por 80 TL.", lastro)).toEqual(["price:TRY:8000"]);
  });
});
