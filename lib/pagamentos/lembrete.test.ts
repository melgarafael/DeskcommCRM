import { describe, expect, it } from "vitest";

import { DESCANSO_DEPOIS_DO_ENVIO_MS, lembreteDevido } from "./lembrete";

const AGORA = { ms: Date.parse("2026-12-30T13:00:00Z"), hoje: "2026-12-30", hora: 10 };
const COBRANCA = {
  status: "pendente" as const,
  gateway_id: "conta",
  vence_em: "2026-12-30",
  enviado_em: "2026-12-28T13:00:00Z",
  lembrete_vespera_em: null,
  lembrete_dia_em: null,
};
const devido = (c: Partial<Parameters<typeof lembreteDevido>[0]> = {}, agora: Partial<typeof AGORA> = {}) => lembreteDevido({ ...COBRANCA, ...c }, { ...AGORA, ...agora });

describe("lembreteDevido", () => {
  it("lembra no dia e na véspera, uma vez cada", () => {
    expect(devido()).toBe("dia");
    expect(devido({ vence_em: "2026-12-31" })).toBe("vespera");
    expect(devido({ lembrete_dia_em: "2026-12-30T12:00:00Z" })).toBeNull();
    expect(devido({ vence_em: "2026-12-31", lembrete_vespera_em: "2026-12-30T12:00:00Z" })).toBeNull();
    expect(devido({ vence_em: "2027-01-01" })).toBeNull();
  });

  it("não lembra o que já não está aberto, não foi enviado ou não dá para conferir", () => {
    for (const status of ["paga", "a_conferir", "cancelada", "expirada", "sugerida", "criando"] as const) expect(devido({ status }), status).toBeNull();
    expect(devido({ enviado_em: null })).toBeNull();
    expect(devido({ gateway_id: null })).toBeNull();
    expect(devido({ vence_em: null })).toBeNull();
  });

  it("espera a hora da empresa e o descanso depois do envio", () => {
    expect(devido({}, { hora: 8 })).toBeNull();
    const enviadoHa = (ms: number) => new Date(AGORA.ms - ms).toISOString();
    expect(devido({ enviado_em: enviadoHa(DESCANSO_DEPOIS_DO_ENVIO_MS - 1) })).toBeNull();
    expect(devido({ enviado_em: enviadoHa(DESCANSO_DEPOIS_DO_ENVIO_MS) })).toBe("dia");
    // Enviada hoje, vence amanhã: um lembrete só, o de amanhã.
    expect(devido({ vence_em: "2026-12-31", enviado_em: enviadoHa(DESCANSO_DEPOIS_DO_ENVIO_MS) })).toBeNull();
  });
});
