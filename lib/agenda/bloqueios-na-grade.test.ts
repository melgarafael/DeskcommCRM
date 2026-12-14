/**
 * O CONTRATO DA LEITURA QUE A GRADE DESENHA (#5852).
 *
 * A tela confia neste parse: `tipo` decide a cor e a palavra da faixa, e um tipo
 * desconhecido não tem desenho. Falhar aqui é melhor que desenhar "indisponível"
 * sobre o que ninguém sabe o que é.
 *
 * O que fica preso:
 *   1. os três tipos atravessam o parse com nome, motivo, agenda e instantes;
 *   2. `motivo`/`fonte` ausentes viram `null` — nunca `undefined` na tela;
 *   3. um `tipo` inventado e uma data sem fuso são RECUSADOS.
 */
import { describe, expect, it } from "vitest";

import { bloqueiosDaGrade } from "./bloqueios-na-grade";

const SERVICO = {
  id: "b1",
  tipo: "servico",
  nome: "Laser CO2",
  fonte: null,
  motivo: "Manutencao",
  comeca: "2026-12-19T10:00:00+00:00",
  termina: "2026-12-19T11:00:00+00:00",
};

describe("#5852 — a leitura que a grade desenha", () => {
  it("os três tipos atravessam o parse com o que a faixa precisa", () => {
    const lidos = bloqueiosDaGrade([
      SERVICO,
      { ...SERVICO, id: "b2", tipo: "recurso", nome: "Laser portatil", motivo: "Locado" },
      {
        ...SERVICO,
        id: "t1:a:1:2",
        tipo: "agenda",
        nome: "Laser CO2",
        fonte: "Aparelhos locados",
        motivo: null,
      },
    ]);

    expect(lidos.map((b) => b.tipo)).toEqual(["servico", "recurso", "agenda"]);
    expect(lidos[1]).toMatchObject({ nome: "Laser portatil", motivo: "Locado" });
    // A agenda externa não tem motivo: quem nomeia a origem é o nome da agenda.
    expect(lidos[2]).toMatchObject({ fonte: "Aparelhos locados", motivo: null });
  });

  it("campo ausente vira `null` — a faixa nunca recebe `undefined`", () => {
    const [semNada] = bloqueiosDaGrade([
      {
        id: "x",
        tipo: "servico",
        nome: "Consulta",
        comeca: SERVICO.comeca,
        termina: SERVICO.termina,
      },
    ]);
    expect(semNada).toMatchObject({ fonte: null, motivo: null });
  });

  it("lista vazia ou `null` do banco devolve lista vazia, não erro", () => {
    expect(bloqueiosDaGrade([])).toEqual([]);
    expect(bloqueiosDaGrade(null)).toEqual([]);
  });

  it("um tipo inventado é RECUSADO — a faixa não teria desenho para ele", () => {
    expect(() => bloqueiosDaGrade([{ ...SERVICO, tipo: "ferias" }])).toThrow();
  });

  it("data sem fuso é RECUSADA — o recorte é de instantes", () => {
    expect(() => bloqueiosDaGrade([{ ...SERVICO, comeca: "2026-12-19T10:00:00" }])).toThrow();
  });
});
