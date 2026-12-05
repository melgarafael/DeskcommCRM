/**
 * O teto de vagas por dia é o que o contrato do convênio cobra (#5369): a
 * clínica atende 20 no dia e no máximo 8 de convênio. Sem ele, o agente de IA
 * oferece toda vaga publicada e o agendamento é desfeito à mão.
 */
import { describe, expect, it } from "vitest";

import { aplicarTetoDeVagas, MOTIVO_DO_TETO } from "./teto-de-vagas";

const SP = "America/Sao_Paulo";

/** Uma prévia de horário, como `fn_calendar_service_preview` devolve. */
function vaga(startsAt: string, extra: { available?: boolean; occupied?: number } = {}) {
  return {
    starts_at: startsAt,
    available: extra.available ?? true,
    occupied: extra.occupied ?? 0,
    reason: null as string | null,
    remaining_capacity: null as number | null,
  };
}

describe("o teto de vagas por dia do serviço", () => {
  it("corta as vagas que passam da cota do dia — e as barradas dizem por quê", () => {
    // Quatro horários livres numa terça; cota de 2 de convênio no dia.
    const dia = ["13", "14", "15", "16"].map((h) => vaga(`2026-12-01T${h}:00:00-03:00`));

    const saida = aplicarTetoDeVagas(dia, SP, 2);

    expect(saida.map((l) => l.available)).toEqual([true, true, false, false]);
    expect(saida.map((l) => l.reason)).toEqual([null, null, MOTIVO_DO_TETO, MOTIVO_DO_TETO]);
    expect(saida[2]?.remaining_capacity).toBe(0);
    expect(MOTIVO_DO_TETO).toBe("teto_de_vagas_por_dia");
  });

  it("as vagas já tomadas no dia comem a cota antes de qualquer oferta", () => {
    // Duas tomadas (occupied 1 cada) + cota 3 → sobra UMA vaga para oferecer.
    const dia = [
      vaga("2026-12-01T08:00:00-03:00", { available: false, occupied: 1 }),
      vaga("2026-12-01T09:00:00-03:00", { available: false, occupied: 1 }),
      vaga("2026-12-01T10:00:00-03:00"),
      vaga("2026-12-01T11:00:00-03:00"),
    ];

    const saida = aplicarTetoDeVagas(dia, SP, 3);

    expect(saida.filter((l) => l.available).map((l) => l.starts_at)).toEqual([
      "2026-12-01T10:00:00-03:00",
    ]);
    expect(saida[3]?.reason).toBe(MOTIVO_DO_TETO);
  });

  it("cota já gasta no dia: nenhuma vaga é oferecida", () => {
    const dia = [
      vaga("2026-12-01T08:00:00-03:00", { available: false, occupied: 2 }),
      vaga("2026-12-01T10:00:00-03:00"),
    ];

    const saida = aplicarTetoDeVagas(dia, SP, 2);

    expect(saida.every((l) => l.available === false)).toBe(true);
    expect(saida[1]?.reason).toBe(MOTIVO_DO_TETO);
  });

  it("a cota é POR DIA: dois dias com teto 1 oferecem uma vaga cada", () => {
    const semana = [
      vaga("2026-12-01T10:00:00-03:00"),
      vaga("2026-12-01T11:00:00-03:00"),
      vaga("2026-12-02T10:00:00-03:00"),
      vaga("2026-12-02T11:00:00-03:00"),
    ];

    const saida = aplicarTetoDeVagas(semana, SP, 1);

    expect(saida.filter((l) => l.available).map((l) => l.starts_at)).toEqual([
      "2026-12-01T10:00:00-03:00",
      "2026-12-02T10:00:00-03:00",
    ]);
  });

  it("o dia é o dia LOCAL do serviço: 02h UTC de terça ainda é a cota de segunda", () => {
    // 2026-12-02T02:00Z = 2026-12-01 23:00 em São Paulo.
    const semana = [
      vaga("2026-12-01T10:00:00-03:00"), // segunda, 10h local
      vaga("2026-12-02T02:00:00.000Z"), // segunda, 23h local — mesmo dia do teto
      vaga("2026-12-02T10:00:00-03:00"), // terça, 10h local — outro dia
    ];

    const saida = aplicarTetoDeVagas(semana, SP, 1);

    expect(saida.map((l) => l.available)).toEqual([true, false, true]);
    expect(saida[1]?.reason).toBe(MOTIVO_DO_TETO);
  });

  it("serviço sem teto não muda nada — é o padrão da coluna nova", () => {
    const dia = [vaga("2026-12-01T10:00:00-03:00"), vaga("2026-12-01T11:00:00-03:00")];

    expect(aplicarTetoDeVagas(dia, SP, null).map((l) => l.available)).toEqual([true, true]);
    expect(aplicarTetoDeVagas(dia, SP, 0).map((l) => l.available)).toEqual([true, true]);
  });
});
