import { describe, expect, it } from "vitest";

import { corteDaEspera } from "@/lib/trabalhadores/metricas/espera";

const SP = "America/Sao_Paulo";
const jornada = (start: string, end: string, dias = [1, 2, 3, 4, 5], timezone = SP) => ({ timezone, windows: dias.map((dow) => ({ dow, start, end })) });
/** Desde quando alguém teria de esperar para já ser espera longa. 16/03/2026 é segunda-feira. */
const corte = (agora: string, minutos: number, ...jornadas: ReturnType<typeof jornada>[]) => corteDaEspera(new Date(agora), minutos, jornadas).toISOString();

describe("a partir de quando a espera é longa", () => {
  it.each([
    ["sem jornada conta o relógio inteiro", corte("2026-03-16T12:30:00Z", 60), "2026-03-16T11:30:00.000Z"],
    ["jornada sem janela não restringe", corte("2026-03-16T12:30:00Z", 60, { timezone: SP, windows: [] }), "2026-03-16T11:30:00.000Z"],
    ["segunda às 9h30, com 60 minutos: volta até sexta às 17h30", corte("2026-03-16T12:30:00Z", 60, jornada("09:00", "18:00")), "2026-03-13T20:30:00.000Z"],
    ["fora do horário o tempo não anda", corte("2026-03-15T15:00:00Z", 60, jornada("09:00", "18:00")), "2026-03-13T20:00:00.000Z"],
    ["duas jornadas que se cruzam não contam o mesmo minuto duas vezes", corte("2026-03-16T19:00:00Z", 420, jornada("09:00", "14:00"), jornada("12:00", "18:00")), "2026-03-16T12:00:00.000Z"],
    ["23:59 vai até a virada do dia", corte("2026-03-17T03:30:00Z", 60, jornada("08:00", "23:59", [1]), jornada("00:00", "08:00", [2])), "2026-03-17T02:30:00.000Z"],
    ["jornada curta demais para o limite tem fim", corte("2026-03-16T12:30:00Z", 1440, jornada("09:00", "09:01", [1])), "2026-01-15T12:30:00.000Z"],
  ])("%s", (_nome, veio, esperado) => expect(veio).toBe(esperado));
});
