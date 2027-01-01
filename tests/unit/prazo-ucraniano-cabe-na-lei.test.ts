/**
 * A lei ucraniana (nº 2297-VI, art. 8, parte 2, item 4, e art. 16, parte 5) dá
 * 30 dias corridos para responder ao titular. O produto conta 7 e 15 dias ÚTEIS
 * pelo calendário do perfil: se alguém acrescentar feriados ou alongar o prazo a
 * ponto de passar da lei, este teste fica vermelho.
 */
import { describe, expect, it } from "vitest";

import { perfilDoPais } from "@/lib/legal/perfil-do-pais";
import { computeDueAt } from "@/lib/lgpd/sla";

const DIA_MS = 86_400_000;

describe("prazo do titular na Ucrânia", () => {
  it.each([7, 15])("%i dias úteis nunca passam de 30 dias corridos (2026 a 2030)", (uteis) => {
    const feriados = new Set(perfilDoPais("UA").calendario.feriados);
    let pior = 0;
    for (let d = Date.UTC(2026, 0, 1); d < Date.UTC(2031, 0, 1); d += DIA_MS) {
      const corridos = (computeDueAt(new Date(d), uteis, feriados).getTime() - d) / DIA_MS;
      pior = Math.max(pior, corridos);
    }
    expect(pior).toBeGreaterThan(uteis);
    expect(pior).toBeLessThanOrEqual(30);
  });
});
