import { describe, expect, it } from "vitest";

import { rotuloLegivel } from "./rotulo-legivel";

describe("rotuloLegivel", () => {
  it("troca separadores por espaço e capitaliza só a primeira letra", () => {
    expect(rotuloLegivel("buscar_produtos")).toBe("Buscar produtos");
    expect(rotuloLegivel("historico-de-pedidos")).toBe("Historico de pedidos");
    expect(rotuloLegivel("listarEventosDaSemana")).toBe("Listar eventos da semana");
  });

  it("devolve o nome original quando não sobra palavra", () => {
    expect(rotuloLegivel("__")).toBe("__");
  });
});
