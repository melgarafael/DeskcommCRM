import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isoComOffset, paraCampoLocal } from "./horario-do-agendamento";

// O fuso do processo é forçado por caso e restaurado no fim: a conversão depende
// dele, e a máquina de quem roda o teste não pode decidir o resultado.
const TZ_ORIGINAL = process.env.TZ;
function usarFuso(fuso: string) {
  process.env.TZ = fuso;
}
beforeEach(() => usarFuso("UTC"));
afterEach(() => {
  if (TZ_ORIGINAL === undefined) delete process.env.TZ;
  else process.env.TZ = TZ_ORIGINAL;
});

describe("isoComOffset", () => {
  it("devolve o instante com o deslocamento do fuso, sem 'Z'", () => {
    usarFuso("America/Sao_Paulo");
    expect(isoComOffset("2026-12-25T10:30")).toBe("2026-12-25T10:30:00-03:00");
  });

  it("campo vazio ou inválido não vira data", () => {
    expect(isoComOffset("")).toBeNull();
    expect(isoComOffset("não é data")).toBeNull();
  });

  describe("America/Sao_Paulo (sem horário de verão desde 2019)", () => {
    it("é sempre -03:00", () => {
      usarFuso("America/Sao_Paulo");
      expect(isoComOffset("2026-01-15T08:00")).toBe("2026-01-15T08:00:00-03:00");
      expect(isoComOffset("2026-07-15T08:00")).toBe("2026-07-15T08:00:00-03:00");
    });
  });

  describe("Asia/Kolkata (+05:30: o deslocamento tem minutos)", () => {
    it("escreve o deslocamento com os 30 minutos", () => {
      usarFuso("Asia/Kolkata");
      expect(isoComOffset("2026-12-25T10:30")).toBe("2026-12-25T10:30:00+05:30");
      expect(Date.parse(isoComOffset("2026-12-25T10:30")!)).toBe(Date.UTC(2026, 11, 25, 5, 0));
    });
  });

  describe("America/New_York (virada de horário de verão)", () => {
    it("antes e depois da primavera têm deslocamentos diferentes", () => {
      usarFuso("America/New_York");
      // O relógio salta de 02:00 para 03:00 em 08/03/2026.
      expect(isoComOffset("2026-03-08T01:30")).toBe("2026-03-08T01:30:00-05:00");
      expect(isoComOffset("2026-03-08T03:30")).toBe("2026-03-08T03:30:00-04:00");
    });

    it("um horário que não existe (02:30 do salto) vira o instante real, coerente", () => {
      usarFuso("America/New_York");
      const iso = isoComOffset("2026-03-08T02:30")!;
      // O instante que o navegador entende para um horário inexistente é 03:30 EDT:
      // o texto e o deslocamento DEVEM descrever o mesmo instante.
      expect(iso).toBe("2026-03-08T03:30:00-04:00");
      expect(Date.parse(iso)).toBe(Date.UTC(2026, 2, 8, 7, 30));
    });

    it("no outono, o horário repetido (01:30 de 01/11) fica no primeiro, EDT", () => {
      usarFuso("America/New_York");
      const iso = isoComOffset("2026-11-01T01:30")!;
      expect(iso).toBe("2026-11-01T01:30:00-04:00");
      expect(Date.parse(iso)).toBe(Date.UTC(2026, 10, 1, 5, 30));
    });

    it("depois da volta, o deslocamento é -05:00", () => {
      usarFuso("America/New_York");
      expect(isoComOffset("2026-11-01T03:00")).toBe("2026-11-01T03:00:00-05:00");
    });
  });
});

describe("paraCampoLocal", () => {
  it("escreve a data e a hora no fuso do processo, com dois dígitos", () => {
    usarFuso("America/Sao_Paulo");
    expect(paraCampoLocal(new Date("2026-12-25T13:05:00.000Z"))).toBe("2026-12-25T10:05");
    usarFuso("Asia/Kolkata");
    expect(paraCampoLocal(new Date("2026-12-25T13:05:00.000Z"))).toBe("2026-12-25T18:35");
  });

  it("vira o dia quando o fuso o empurra", () => {
    usarFuso("America/New_York");
    expect(paraCampoLocal(new Date("2026-01-01T03:00:00.000Z"))).toBe("2025-12-31T22:00");
  });
});
