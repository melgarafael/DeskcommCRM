import { describe, expect, it } from "vitest";
import { intervalosDaPaginaPrioritaria } from "./paginacao-da-lista";

describe("intervalos das propostas com prioridade", () => {
  it("divide uma página entre rascunhos de IA e as demais", () => {
    expect(intervalosDaPaginaPrioritaria(2, 20, 25)).toEqual({ prioritarias: [20, 24], restantes: [0, 14] });
  });
  it("alcança as páginas após os rascunhos", () => {
    expect(intervalosDaPaginaPrioritaria(3, 20, 25)).toEqual({ prioritarias: null, restantes: [15, 34] });
  });
});
