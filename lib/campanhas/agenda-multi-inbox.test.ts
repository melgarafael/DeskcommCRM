import { describe, expect, it } from "vitest";

import { descreverQuando, estimarTermino, horaEmBrasilia, instanteEmBrasilia, foraDaJanela, intervaloEmSegundos, leadsPorHora, proximaOcorrencia, quantoFalta } from "./agenda-multi-inbox";

// 23/11/2026 22:30 em Brasília = 24/11 01:30 UTC.
const NOITE = new Date("2026-11-24T01:30:00Z");

describe("agenda das campanhas do Multi-inbox", () => {
  it("7h depois das 22h30 é amanhã às 7h de Brasília", () => {
    const q = proximaOcorrencia(7, 0, NOITE);
    expect(q.toISOString()).toBe("2026-11-24T10:00:00.000Z");
    expect(descreverQuando(q, NOITE)).toBe("amanhã às 07:00");
    expect(quantoFalta(q, NOITE)).toBe("faltam 8 h 30 min");
  });

  it("um horário que ainda não passou é hoje", () => {
    const manha = new Date("2026-11-24T09:00:00Z"); // 06:00 em Brasília
    const q = proximaOcorrencia(7, 0, manha);
    expect(q.toISOString()).toBe("2026-11-24T10:00:00.000Z");
    expect(descreverQuando(q, manha)).toBe("hoje às 07:00");
  });

  it("intervalo em minutos vira segundos e recusa o que não faz sentido", () => {
    expect(intervaloEmSegundos(6, 12)).toEqual({ min: 360, max: 720 });
    expect(intervaloEmSegundos(12, 6)).toBeNull();
    expect(intervaloEmSegundos(0, 5)).toBeNull();
    expect(intervaloEmSegundos(10, 2000)).toBeNull();
    expect(leadsPorHora(6, 12)).toBeCloseTo(6.7, 1);
  });

  it("a janela padrão é 7h–22h", () => {
    expect(foraDaJanela(6)).toBe(true);
    expect(foraDaJanela(7)).toBe(false);
    expect(foraDaJanela(22)).toBe(true);
  });
});

describe("divisão dos leads entre os números", () => {
  it("20 leads em 3 números com meta 5/10/5 saem em 1 dia, proporcional à meta", async () => {
    const { dividirLeads } = await import("./agenda-multi-inbox");
    const d = dividirLeads(20, [{ id: "a", meta: 5 }, { id: "b", meta: 10 }, { id: "c", meta: 5 }]);
    expect(d.dias).toBe(1);
    expect(d.porNumero.map((x) => x.total)).toEqual([5, 10, 5]);
    expect(d.porNumero.reduce((s, x) => s + x.total, 0)).toBe(20);
  });
  it("mais leads que a meta do dia: vários dias, e o primeiro dia não passa da meta", async () => {
    const { dividirLeads } = await import("./agenda-multi-inbox");
    const d = dividirLeads(39, [{ id: "a", meta: 5 }, { id: "b", meta: 10 }]);
    expect(d.dias).toBe(3);
    expect(d.porNumero.map((x) => x.primeiroDia)).toEqual([5, 10]);
    expect(d.porNumero.reduce((s, x) => s + x.total, 0)).toBe(39);
  });
});

describe("estimarTermino", () => {
  const inicio = instanteEmBrasilia("2026-11-28", 8, 0);
  it("30 leads a cada 9 min, cabendo no dia: acaba no mesmo dia", () => {
    const r = estimarTermino({ inicio, leads: 30, porDia: 60, mediaMin: 9, semJanela: false })!;
    expect(r.dias).toBe(1);
    expect(horaEmBrasilia(r.fim)).toMatchObject({ dia: "2026-11-28", h: 12, m: 21 });
  });
  it("a meta do dia batida empurra o resto para as 7h seguintes", () => {
    const r = estimarTermino({ inicio, leads: 30, porDia: 20, mediaMin: 9, semJanela: false })!;
    expect(r.dias).toBe(2);
    expect(horaEmBrasilia(r.fim)).toMatchObject({ dia: "2026-11-29", h: 8, m: 21 });
  });
  it("a janela fecha às 22h: o que não coube vai para o dia seguinte", () => {
    const tarde = instanteEmBrasilia("2026-11-28", 21, 0);
    const r = estimarTermino({ inicio: tarde, leads: 10, porDia: 100, mediaMin: 10, semJanela: false })!;
    expect(r.dias).toBe(2);
    expect(horaEmBrasilia(r.fim).dia).toBe("2026-11-29");
  });
  it("sem leads ou sem ritmo não há estimativa", () => {
    expect(estimarTermino({ inicio, leads: 0, porDia: 10, mediaMin: 5, semJanela: false })).toBeNull();
  });
});
