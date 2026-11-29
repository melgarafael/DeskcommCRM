import { describe, expect, it } from "vitest";

import { patchDoStatus } from "@/hooks/team/useAttendants";
import { availabilityPatchSchema } from "@/lib/schemas/routing";

import { statusDoAtendente } from "./status-do-atendente";

const agora = new Date("2026-11-30T15:00:00Z"); // segunda, 12h em São Paulo
const semJornada = { timezone: "America/Sao_Paulo", windows: [] };
const jornadaDaManha = {
  timezone: "America/Sao_Paulo",
  windows: [{ dow: 1, start: "08:00", end: "11:00" }],
};

describe("statusDoAtendente", () => {
  it("de plantão e com a tela aberta = online", () => {
    expect(
      statusDoAtendente({ isAvailable: true, schedule: semJornada, pauseReason: null, presente: true }, agora),
    ).toBe("online");
  });

  it("de plantão sem a tela aberta = offline (só a EXIBIÇÃO; o plantão continua)", () => {
    expect(
      statusDoAtendente({ isAvailable: true, schedule: semJornada, pauseReason: null, presente: false }, agora),
    ).toBe("offline");
  });

  it("com motivo = ausente, mesmo com a tela aberta", () => {
    expect(
      statusDoAtendente({ isAvailable: false, schedule: semJornada, pauseReason: "Almoço", presente: true }, agora),
    ).toBe("away");
  });

  it("motivo só com espaços não conta como ausência", () => {
    expect(
      statusDoAtendente({ isAvailable: true, schedule: semJornada, pauseReason: "   ", presente: true }, agora),
    ).toBe("online");
  });

  it("fora da jornada publicada = offline, mesmo com a chave ligada", () => {
    expect(
      statusDoAtendente({ isAvailable: true, schedule: jornadaDaManha, pauseReason: null, presente: true }, agora),
    ).toBe("offline");
  });
});

describe("patchDoStatus — cada gesto é um patch", () => {
  it("online liga o plantão e apaga o motivo", () => {
    expect(patchDoStatus("online")).toEqual({ is_available: true, pause_reason: null });
  });

  it("ausente manda só o motivo (quem desliga o plantão é o banco)", () => {
    expect(patchDoStatus("away", "  Almoço ")).toEqual({ pause_reason: "Almoço" });
  });

  it("offline desliga o plantão e apaga o motivo", () => {
    expect(patchDoStatus("offline")).toEqual({ is_available: false, pause_reason: null });
  });

  it("os três patches passam no schema da rota", () => {
    for (const p of [patchDoStatus("online"), patchDoStatus("away", "Reunião"), patchDoStatus("offline")]) {
      expect(availabilityPatchSchema.safeParse(p).success).toBe(true);
    }
  });
});

describe("availabilityPatchSchema — pause_reason", () => {
  it("recusa motivo vazio", () => {
    expect(availabilityPatchSchema.safeParse({ pause_reason: "  " }).success).toBe(false);
  });

  it("recusa motivo acima de 80 caracteres (o mesmo CHECK do banco)", () => {
    expect(availabilityPatchSchema.safeParse({ pause_reason: "x".repeat(81) }).success).toBe(false);
  });

  it("recusa ausente e de plantão no mesmo pedido", () => {
    expect(
      availabilityPatchSchema.safeParse({ pause_reason: "Almoço", is_available: true }).success,
    ).toBe(false);
  });
});
