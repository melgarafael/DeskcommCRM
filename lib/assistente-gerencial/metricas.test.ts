import { describe, expect, it, vi } from "vitest";

import { resumoDeOportunidades } from "./metricas";

describe("resumoDeOportunidades", () => {
  it("corta contato pessoal pelo campo calculado, sem descartar negócio sem contato", async () => {
    const consulta = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lt: vi.fn().mockReturnThis(),
      then(resolve: (value: unknown) => void) {
        resolve({ count: 3, error: null });
      },
    };
    const db = { from: vi.fn(() => consulta) } as never;
    const resumo = await resumoDeOportunidades(db, "org-1", new Date("2026-12-31T12:00:00Z"));
    expect(resumo.total).toBe(3);
    expect(consulta.eq).toHaveBeenCalledWith("contato_pessoal", false);
    // Um embed `!inner` em contact_id tiraria da contagem o negócio sem contato (#6008).
    for (const [colunas] of consulta.select.mock.calls) expect(colunas).not.toContain("!inner");
  });
});
