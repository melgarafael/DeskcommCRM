// @vitest-environment node
import { describe, expect, it } from "vitest";

import { montarPrazosDoFunil, semaforo, diasEHoras } from "./prazos-do-funil";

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

const ETAPAS = [
  { id: "a", name: "Contato", expected_duration_hours: 240 },
  { id: "b", name: "Proposta", expected_duration_hours: null },
];

describe("montarPrazosDoFunil", () => {
  const prazos = montarPrazosDoFunil({
    etapas: ETAPAS,
    negocios: [
      negocio("parado", "a", 30),
      negocio("em-dia", "a", 1),
      negocio("sem-valor", "b", 90, { value_cents: null }),
      negocio("em-dolar", "b", 2, { currency: "USD" }),
    ],
    tarefas: [
      { lead_id: "em-dia", due_date: haDias(-1) },
      { lead_id: "parado", due_date: null },
      { lead_id: "parado", due_date: haDias(2) },
    ],
    agora: AGORA,
  });

  it("conta por etapa e não soma moedas diferentes", () => {
    expect(prazos.caixas.map((c) => c.quantidade)).toEqual([2, 2]);
    expect(Object.fromEntries(prazos.caixas[1]!.valor)).toEqual({ USD: 100_00 });
    expect(prazos.caixas[0]!.semaforos).toMatchObject({ estourado: 1, verde: 1 });
    expect(prazos.caixas[1]!.semaforos.sem_prazo).toBe(2);
    expect(prazos.foraDasEtapas).toBeNull();
    expect(prazos.abertos).toBe(4);
    expect(Object.fromEntries(prazos.valor)).toEqual({ BRL: 200_00, USD: 100_00 });
  });

  it("conta as pendências", () => {
    expect(prazos.estourados).toBe(1);
    expect(prazos.semProximaTarefa).toBe(2);
    expect(prazos.comTarefaAtrasada).toBe(1);
    expect(prazos.semValor).toBe(1);
  });

  it("a soma fecha: sem etapa ou em etapa fora do quadro vai para «Fora das etapas»", () => {
    const r = montarPrazosDoFunil({
      etapas: ETAPAS,
      negocios: [
        negocio("no-quadro", "a", 1),
        negocio("sem-etapa", "a", 1, { stage_id: null }),
        negocio("arquivada", "velha", 1),
      ],
      tarefas: [],
      agora: AGORA,
    });
    const nasCaixas = r.caixas.reduce((n, c) => n + c.quantidade, 0);
    expect(r.foraDasEtapas?.quantidade).toBe(2);
    expect(nasCaixas + r.foraDasEtapas!.quantidade).toBe(r.abertos);
  });
});

describe("diasEHoras", () => {
  it("não arredonda prazo em horas para dias", () => {
    expect([6, 36, 48, 0].map(diasEHoras)).toEqual(["6 h", "1 d 12 h", "2 d", "0 h"]);
  });
});
