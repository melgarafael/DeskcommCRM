// @vitest-environment node
import { describe, expect, it } from "vitest";

import { montarPainelDeConsultoria, resultadoDoMes, semaforo } from "./painel-consultoria";

const AGORA = new Date("2026-12-26T12:00:00.000Z");
const haDias = (d: number) => new Date(AGORA.getTime() - d * 86_400_000).toISOString();
const negocio = (id: string, stage: string, dias: number, extra: object = {}) => ({
  id,
  title: id,
  stage_id: stage,
  stage_changed_at: haDias(dias),
  created_at: haDias(200),
  value_cents: 100_00,
  currency: "BRL",
  owner_user_id: null,
  ...extra,
});

describe("semaforo", () => {
  it.each([
    [0, 100, "verde"],
    [50, 100, "verde"],
    [51, 100, "amarelo"],
    [81, 100, "vermelho"],
    [100, 100, "vermelho"],
    [101, 100, "estourado"],
    [999, null, "sem_prazo"],
  ] as const)("%s h de %s → %s", (horas, prazo, esperado) => {
    expect(semaforo(horas, prazo)).toBe(esperado);
  });
});

describe("montarPainelDeConsultoria", () => {
  const painel = montarPainelDeConsultoria({
    etapas: [
      { id: "a", name: "Contato", expected_duration_hours: 240 },
      { id: "b", name: "Proposta", expected_duration_hours: null },
    ],
    negocios: [
      negocio("parado", "a", 30),
      negocio("em-dia", "a", 1),
      negocio("sem-valor", "b", 90, { value_cents: null }),
      negocio("em-dolar", "b", 2, { currency: "USD" }),
    ],
    tarefas: [
      { lead_id: "em-dia", title: "Ligar", due_date: haDias(-1) },
      { lead_id: "parado", title: "Depois", due_date: null },
      { lead_id: "parado", title: "Reunião", due_date: haDias(2) },
    ],
    agora: AGORA,
  });

  it("conta por etapa e não soma moedas diferentes", () => {
    expect(painel.abertos).toBe(4);
    expect(Object.fromEntries(painel.valor)).toEqual({ BRL: 200_00, USD: 100_00 });
    expect(painel.caixas.map((c) => c.quantidade)).toEqual([2, 2]);
    expect(painel.caixas[0]!.semaforos).toMatchObject({ estourado: 1, verde: 1 });
    expect(painel.caixas[1]!.semaforos.sem_prazo).toBe(2);
  });

  it("conta as pendências", () => {
    expect(painel.estourados).toBe(1);
    expect(painel.semProximaTarefa).toBe(2);
    expect(painel.comTarefaAtrasada).toBe(1);
    expect(painel.semValor).toBe(1);
  });

  it("a fila começa pelo estourado, com a tarefa mais antiga, e deixa de fora o que está em dia", () => {
    expect(painel.fila.map((i) => i.id)).toEqual(["parado", "sem-valor", "em-dolar"]);
    expect(painel.fila[0]).toMatchObject({ proximaTarefa: "Reunião", tarefaAtrasada: true, dias: 30 });
  });
});

describe("resultadoDoMes", () => {
  const f = (status: string, lost_reason: string | null = null) => ({
    status,
    lost_reason,
    value_cents: 500_00,
    currency: "BRL",
  });

  it("calcula conversão e motivos, sem contar quem só trocou de funil", () => {
    const r = resultadoDoMes(
      [f("won"), f("lost", "preço"), f("lost", "preço"), f("lost", "troca")],
      (x) => x.lost_reason === "troca",
    );
    expect(r).toMatchObject({ ganhos: 1, perdidos: 2, conversao: 33 });
    expect(r.motivos).toEqual([{ motivo: "preço", quantidade: 2 }]);
  });

  it("mês sem fechamento não vira 0%", () => {
    expect(resultadoDoMes([], () => false).conversao).toBeNull();
  });
});
