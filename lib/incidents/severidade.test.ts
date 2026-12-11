import { describe, expect, it } from "vitest";

import { compararPorSeveridade } from "./severidade";

const ids = (linhas: Array<{ id: string; severity: string }>) => linhas.map((l) => l.id);

describe("compararPorSeveridade", () => {
  const linhas = [
    { id: "i", severity: "info" },
    { id: "c", severity: "critical" },
    { id: "w", severity: "warning" },
  ];

  it("descendente: crítico primeiro — ordem alfabética deixaria ele por último", () => {
    expect(ids([...linhas].sort(compararPorSeveridade("desc")))).toEqual(["c", "w", "i"]);
  });

  it("ascendente: info → warning → critical", () => {
    expect(ids([...linhas].sort(compararPorSeveridade("asc")))).toEqual(["i", "w", "c"]);
  });

  it("severidade fora do vocabulário vai para o fim nas duas direções", () => {
    const comEstranha = [...linhas, { id: "x", severity: "catastrófica" }];
    expect(ids([...comEstranha].sort(compararPorSeveridade("desc")))).toEqual(["c", "w", "i", "x"]);
    expect(ids([...comEstranha].sort(compararPorSeveridade("asc")))).toEqual(["i", "w", "c", "x"]);
  });

  it("empate de severidade desempata pelo id, para a página não trocar linha de lugar", () => {
    const empate = [
      { id: "b", severity: "critical" },
      { id: "a", severity: "critical" },
    ];
    expect(ids([...empate].sort(compararPorSeveridade("desc")))).toEqual(["a", "b"]);
    expect(ids([...empate].sort(compararPorSeveridade("asc")))).toEqual(["a", "b"]);
  });
});
