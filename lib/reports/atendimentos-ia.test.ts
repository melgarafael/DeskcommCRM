import { afterEach, describe, expect, it, vi } from "vitest";

import { periodoDeAtendimentos } from "./atendimentos-ia";

describe("período de atendimentos da IA", () => {
  afterEach(() => vi.useRealTimers());

  it("abre o último mês completo no fuso da organização", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T01:30:00Z"));
    expect(periodoDeAtendimentos(undefined, undefined, "America/Sao_Paulo")).toEqual({
      inicio: "2026-10-01",
      fim: "2026-10-31",
      fuso: "America/Sao_Paulo",
      valido: true,
    });
  });

  it("inclui o dia final e permite consultar somente um dia", () => {
    expect(periodoDeAtendimentos("2026-11-30", "2026-11-30", null).valido).toBe(true);
  });

  it.each([
    ["2026-02-30", "2026-03-02"],
    ["2026-11-30", "2026-11-01"],
    ["2025-11-30", "2026-12-01"],
    [["2026-11-01", "2026-11-02"], "2026-11-30"],
  ])("recusa o período com início %s e fim %s", (inicio, fim) => {
    expect(periodoDeAtendimentos(inicio, fim, null).valido).toBe(false);
  });
});
