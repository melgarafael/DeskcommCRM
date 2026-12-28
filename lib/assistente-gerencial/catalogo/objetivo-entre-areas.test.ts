// @vitest-environment node
import { expect, it } from "vitest";
import { objetivoPorGrupos } from "./objetivo-do-operador";
it("usa o contrato de cada área no pedido conjunto, sem aceitar instruções de ativação ou moeda inválida", () => {
  const meta = {
    mes: "2027-01",
    destino: { escopo: "funil", nome: "Feira" },
    indicador: "vendas_ganhas",
    alvo: 28,
    moeda: null,
  };
  const entrada = { acao: "criar_entrada", nome: "Mostra", funil: "Feira", etapa: "Reserva" };
  const pedido = {
    objetivo: "Preparar a feira",
    grupos_comerciais: null,
    cadastros: null,
    atendimentos: null,
    metas: [meta],
    operacoes: [entrada],
  };
  expect(objetivoPorGrupos.parse(pedido)).toEqual(pedido);
  for (const caso of [
    { metas: [{ ...meta, moeda: "reais" }] },
    { operacoes: [{ ...entrada, ativa: true }] },
    { metas: Array(9).fill(meta) },
  ]) {
    expect(objetivoPorGrupos.safeParse({ ...pedido, ...caso }).success).toBe(false);
  }
});
