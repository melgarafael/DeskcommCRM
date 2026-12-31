import { describe, expect, it } from "vitest";
import { nomeDaSituacao } from "./situacoes";

describe("nomeDaSituacao", () => {
  it("retorna o nome da situação correspondente ao código", () => {
    expect(nomeDaSituacao(11, [{ id: 11, status: "Desmarcado pelo paciente" }])).toBe(
      "Desmarcado pelo paciente",
    );
  });

  it("retorna null quando o código não está na lista", () => {
    expect(nomeDaSituacao(99, [{ id: 11, status: "Marcado" }])).toBeNull();
  });

  it("retorna null para uma lista vazia", () => {
    expect(nomeDaSituacao(11, [])).toBeNull();
  });

  it("retorna null quando a lista não foi informada", () => {
    expect(nomeDaSituacao(11, undefined)).toBeNull();
  });

  it("retorna null para um nome em branco", () => {
    expect(nomeDaSituacao(11, [{ id: 11, status: "  " }])).toBeNull();
  });
});
