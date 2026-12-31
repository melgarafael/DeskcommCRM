/** A trava de preço lê hryvnia na organização em UAH, e só lá. */
import { describe, expect, it } from "vitest";

import {
  concessoesSemLastro,
  lastroDoContexto,
} from "@/lib/agent-engine/guardrails/lastro-comercial";
import { decidePromise, extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";
import { perfilDaEmpresaNova } from "@/lib/auth/perfil-da-empresa-nova";
import { MOEDAS_SERVIDAS, formatCents, parseReaisToCents } from "@/lib/money";

const precos = (texto: string, moeda = "UAH") =>
  extractPromises(texto, moeda)
    .filter((p) => p.kind === "price")
    .map((p) => `${p.moeda ?? "BRL"}:${p.value}`);

describe("hryvnia é moeda servida", () => {
  // `uk` como idioma de tela vive noutro ramo; aqui prova-se o país → moeda.
  it("entra na lista e é a moeda de quem se cadastra com região UA", () => {
    expect(MOEDAS_SERVIDAS as readonly string[]).toContain("UAH");
    expect(perfilDaEmpresaNova({ acceptLanguage: "en-UA,en;q=0.9" }).currency).toBe("UAH");
  });
  it.each([
    ["1500", 150000],
    ["1 500", 150000],
    ["1500,50", 150050],
    ["1 234,50", 123450],
  ])("o que a pessoa digita: %s", (texto, cents) => {
    expect(parseReaisToCents(texto, "UAH")).toBe(cents);
  });
});

describe("a trava lê o preço em hryvnia", () => {
  it.each([
    ["Вартість 1500 грн", [150000]],
    ["1500грн.", [150000]],
    ["Ціна: 1 500 грн", [150000]],
    ["1 234,50 ₴", [123450]],
    ["₴450", [45000]],
    ["грн 450", [45000]],
    ["UAH 450.50", [45050]],
    ["450 гривень", [45000]],
    ["1 гривня", [100]],
    ["1 гривню", [100]],
    ["21 гривню", [2100]],
    ["Оплата 5 гривнями", [500]],
    ["2 тис. грн", [200000]],
    ["1,5 тисячі гривень", [150000]],
    ["2к грн", [200000]],
    ["від 500 до 700 грн", [50000, 70000]],
    ["500–700 грн", [50000, 70000]],
    [formatCents(123450, "UAH"), [123450]],
  ])("%s", (texto, esperado) => {
    expect(precos(texto).sort()).toEqual(esperado.map((c) => `UAH:${c}`).sort());
  });

  it.each([
    "Замовлення №1500",
    "Працюємо з 9 до 18",
    "Модель 450 у наявності",
    "пакет 500 гр",
    "Площа 2 тис. м²",
  ])("não é preço: %s", (texto) => expect(precos(texto)).toEqual([]));

  it.each(["Ⅻ гривню", "Ⅻ гривнями"])("numeral sem leitura ao lado da hryvnia flexionada: %s", (texto) => {
    expect(extractPromises(texto, "UAH")[0]?.kind).toBe("unreadable");
  });

  it("fora da organização em UAH nada muda", () => {
    expect(precos("1500 грн", "BRL")).toEqual([]);
  });

  it("veta abaixo do mínimo e responde em hryvnia", () => {
    const d = decidePromise({
      candidate: "Зроблю за 100 грн",
      table: { minPriceCents: 50000 },
      moedaDaOrg: "UAH",
    });
    expect(d.allow).toBe(false);
    expect(d.reason).toContain(formatCents(50000, "UAH"));
    expect(d.reason).not.toContain("R$");
  });
});

describe("o lastro comercial lê a tabela da organização em hryvnia", () => {
  const lastro = (material: string) =>
    lastroDoContexto({
      materialDaOrganizacao: [material],
      contexto: {
        contact: { name: "Олена", phone: null, email: null, tags: [], is_blocked: false },
        messages: [
          {
            direction: "inbound",
            body: "Мені казали 450 грн",
            sent_at: "2026-12-20T10:00:00+02:00",
          },
        ],
        last_proposal: null,
      },
      atual: { texto: null, remetente: null },
      memoriaDoModelo: [],
      moedaDaOrg: "UAH",
    });
  // "confirm" é marcador pt da frase de condição: a frase mista é o que aciona a trava hoje.
  const candidata = "Confirmado: 450 грн";

  it.each(["Стрижка — 450 грн", "Стрижка;450,00", "Стрижка;450.00"])(
    "o material dá lastro: %s",
    (m) => {
      expect(concessoesSemLastro(candidata, lastro(m))).toEqual([]);
    },
  );
  it("o que só o cliente trouxe não dá", () => {
    expect(concessoesSemLastro(candidata, lastro("Перукарня."))).toEqual(["price:UAH:45000"]);
  });
});
