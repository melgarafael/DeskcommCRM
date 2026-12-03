import { describe, expect, it } from "vitest";

import { oQueSegura } from "./o-que-segura";

/**
 * A TELA DIZ O QUE SEGURA — sem adivinhar.
 *
 * Metade do defeito da #5421 era o silêncio: "Na fila" e 0% não dizem se o
 * número caiu, se a janela fechou ou se o teto do dia estourou. O que a tela
 * sabe de verdade é o estado das conexões; o resto ela aponta onde conferir.
 */

const numero = (id: string, status: string | null) => ({
  id,
  rotulo: `Número ${id}`,
  status,
});

const BASE = { status: "running", pendentes: 8, enviados: 0 };

describe("o que segura o envio da campanha", () => {
  it("nenhum número WORKING: nomeia os números caídos, que é o caso do QR desconectado", () => {
    const r = oQueSegura({
      ...BASE,
      numeros: [numero("a", "STOPPED"), numero("c", null)],
    });
    expect(r).toEqual({ tipo: "sem_numero_conectado", numeros: ["Número a", "Número c"] });
  });

  it("um número no ar não absolve o outro: com pelo menos um WORKING o diagnóstico é o ritmo", () => {
    const r = oQueSegura({
      ...BASE,
      numeros: [numero("a", "STOPPED"), numero("b", "WORKING")],
    });
    expect(r).toEqual({ tipo: "conectado_sem_envio" });
  });

  it("campanha que não está enviando não ganha diagnóstico", () => {
    expect(oQueSegura({ ...BASE, status: "paused", numeros: [numero("a", "STOPPED")] })).toBeNull();
    expect(oQueSegura({ ...BASE, status: "draft", numeros: [numero("a", "STOPPED")] })).toBeNull();
  });

  it("fila vazia ou já com algo na rua não é 'não sai nada'", () => {
    expect(oQueSegura({ ...BASE, pendentes: 0, numeros: [numero("a", "STOPPED")] })).toBeNull();
    expect(oQueSegura({ ...BASE, enviados: 1, numeros: [numero("a", "STOPPED")] })).toBeNull();
  });

  it("agendada com número no ar não culpa o ritmo: quem segura é o horário do agendamento", () => {
    expect(
      oQueSegura({ ...BASE, status: "scheduled", numeros: [numero("a", "WORKING")] }),
    ).toBeNull();
  });

  it("agendada com o número caído avisa a tempo de reconectar", () => {
    expect(
      oQueSegura({ ...BASE, status: "scheduled", numeros: [numero("a", "STOPPED")] }),
    ).toEqual({ tipo: "sem_numero_conectado", numeros: ["Número a"] });
  });

  it("pool ainda não carregado não vira 'nenhum número conectado'", () => {
    expect(oQueSegura({ ...BASE, numeros: [] })).toBeNull();
  });
});
