import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";

/**
 * TEXTO DE TELA NÃO CITA O PROCESSO DE QUEM DESENVOLVE.
 *
 * O aviso de /admin/platform-admins dizia "Conforme Spec 01 §3.4 T-04" e levava
 * a um runbook que não existe (D083 e D085 de `curso/ACHADOS.md`); a tela de
 * cobrança prometia a "Fase 2 do roadmap". Quem opera o sistema não tem acesso a
 * esses documentos e não consegue agir com essa informação.
 *
 * A régua lê as chaves do dicionário, que são os textos em português das telas.
 */
const REFERENCIA_INTERNA =
  /\bspec \d+|§|\b[ST]-\d+(\.\d+)?\b|\bfase \d+ do roadmap|\broadmap\b|\b(nesta|próximas?) fatias?\b|\bfatia seguinte\b|\brunbook\b|\bDBA\b/i;

/** Chaves que nenhuma tela usa mais e seguem só no dicionário. A lista só encolhe. */
const SEM_TELA = new Set([
  "Stub: o runtime real é entregue na S-13.08. O trace abaixo é simulado.",
  "Nesta primeira versão a meta é da EMPRESA inteira, para a quantidade de vendas ganhas: o que conta é o negócio fechado como ganho dentro do mês. Meta por vendedor, por período maior e por funil ficam para as próximas fatias.",
]);

describe("texto de tela sem referência interna", () => {
  const chaves = Object.keys(DICIONARIO);

  it("a régua reconhece os textos que motivaram este teste", () => {
    for (const texto of [
      "Conforme Spec 01 §3.4 T-04: adição, remoção ou alteração de",
      "Use “Impersonate” (em breve, S-11.07) para responder.",
      "Billing entra na Fase 2 do roadmap.",
      "Metas por trimestre ficam para uma próxima fatia.",
      "O envio entra na fatia seguinte.",
      "Ver runbook →",
    ]) {
      expect(texto).toMatch(REFERENCIA_INTERNA);
    }
  });

  it("nenhum texto do dicionário cita spec, story, fase, runbook ou DBA", () => {
    expect(chaves.length).toBeGreaterThan(1000);
    expect(chaves.filter((c) => REFERENCIA_INTERNA.test(c) && !SEM_TELA.has(c))).toEqual([]);
  });

  it("o aviso de administradores da plataforma não aponta para documento", () => {
    const fonte = readFileSync("components/admin/platform-admins/DBAOnlyNotice.tsx", "utf8");
    expect(fonte).not.toMatch(/href=|\.md\b/);
  });
});
