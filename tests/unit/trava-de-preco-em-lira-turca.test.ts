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
});
