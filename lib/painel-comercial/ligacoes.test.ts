import { describe, expect, it } from "vitest";

import { agregarLigacoes, type TentativaDeLigacao } from "./ligacoes";

/** Fixture sintética, sem PII: identificadores de lista inventados, agente fictício. */
function t(over: Partial<TentativaDeLigacao>): TentativaDeLigacao {
  return {
    em: "2026-12-10T13:00:00Z",
    campanha_id: "348218",
    campanha: "Campanha A",
    agente: null,
    fala_s: 0,
    tabulacao: null,
    desligamento: null,
    identificador: "cv-1",
    ...over,
  };
}

const FIXTURE: TentativaDeLigacao[] = [
  // discador sem atendimento
  t({ desligamento: "Não atendeu", identificador: "cv-1" }),
  t({ desligamento: "Caixa postal", identificador: "cv-2", fala_s: 12 }), // fala SEM agente: não é conversa
  // conversas da SDR
  t({ agente: "SDR Teste", fala_s: 90, tabulacao: "Conectou", identificador: "cv-3" }),
  t({ agente: "SDR Teste", fala_s: 30, tabulacao: "Sem interesse", identificador: "cv-3" }),
  t({ agente: "SDR Teste", fala_s: 0, tabulacao: "Retornar depois", identificador: "cv-4" }), // agente sem fala
  // outra campanha, outro dia (01h UTC de 11/12 ainda é 10/12 em São Paulo)
  t({ em: "2026-12-11T01:00:00Z", campanha_id: "349339", campanha: "Campanha B", agente: "SDR Teste", fala_s: 60, tabulacao: "conectou", identificador: "safira-9" }),
];

describe("agregação das ligações do discador", () => {
  const r = agregarLigacoes(FIXTURE, "America/Sao_Paulo");

  it("tentativas e conversas da SDR (agente + fala > 0; fala sem agente não conta)", () => {
    expect(r.tentativas).toBe(6);
    expect(r.conversas).toBe(3);
  });

  it("minutos falados só das conversas da SDR", () => {
    expect(r.minutos).toBe(3); // (90 + 30 + 60) / 60
  });

  it("conexões pela tabulação Conectou (sem caixa) e a taxa sobre as conversas", () => {
    expect(r.conexoes).toBe(2);
    expect(r.taxa_de_conexao).toBeCloseTo(2 / 3);
  });

  it("contatos únicos pelo identificador da lista", () => {
    expect(r.contatos_unicos).toBe(5);
  });

  it("série diária no fuso de São Paulo", () => {
    expect(r.por_dia).toEqual([{ dia: "2026-12-10", tentativas: 6, conversas: 3, conexoes: 2 }]);
  });

  it("por campanha, tabulações, desligamentos e agente", () => {
    expect(r.por_campanha.map((c) => [c.campanha_id, c.tentativas])).toEqual([
      ["348218", 5],
      ["349339", 1],
    ]);
    expect(r.tabulacoes.find((x) => x.nome === "Sem interesse")?.total).toBe(1);
    expect(r.desligamentos).toHaveLength(2);
    expect(r.por_agente).toEqual([
      { agente: "SDR Teste", tentativas: 4, conversas: 3, minutos: 3, conexoes: 2, taxa: 2 / 3 },
    ]);
  });

  it("sem tentativa, sem divisão por zero", () => {
    const vazio = agregarLigacoes([], "America/Sao_Paulo");
    expect(vazio.taxa_de_conexao).toBeNull();
    expect(vazio.tentativas).toBe(0);
  });
});
