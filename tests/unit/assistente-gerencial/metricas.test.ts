import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resumoDeOportunidades } from "@/lib/assistente-gerencial/metricas";

function mockBanco(contagens: number[]) {
  const chamadas: Array<{ campo: string; valor: string }> = [];
  let i = 0;
  const db = {
    from(tabela: string) {
      expect(tabela).toBe("crm_leads");
      const valor = contagens[i++] ?? 0;
      const builder = {
        select: vi.fn(() => builder),
        eq: vi.fn((campo: string, v: string) => {
          chamadas.push({ campo, valor: v });
          return builder;
        }),
        gte: vi.fn((campo: string, v: string) => {
          chamadas.push({ campo, valor: v });
          return builder;
        }),
        lt: vi.fn((campo: string, v: string) => {
          chamadas.push({ campo: campo + "_ate_exclusivo", valor: v });
          return builder;
        }),
        then: (resolve: (resultado: { error: null; count: number }) => void) =>
          resolve({ error: null, count: valor }),
      };
      return builder;
    },
  };
  return { db: db as unknown as SupabaseClient, chamadas };
}

describe("indicadores do assistente", () => {
  it("filtra TODOS os agregados pela organização, e não recebe org do cliente", async () => {
    const { db, chamadas } = mockBanco([10, 6, 3, 1]);
    const resumo = await resumoDeOportunidades(
      db,
      "org-autorizada",
      new Date("2026-10-22T12:00:00Z"),
    );
    expect(resumo).toMatchObject({ total: 10, abertos: 6, ganhos: 3, perdidos: 1 });
    expect(chamadas.filter((c) => c.campo === "organization_id")).toEqual(
      Array(4).fill({ campo: "organization_id", valor: "org-autorizada" }),
    );
  });
  it("usa o período configurado sem fabricar faturamento", async () => {
    const { db, chamadas } = mockBanco([4, 3, 1, 0]);
    const resumo = await resumoDeOportunidades(
      db,
      "org-autorizada",
      new Date("2026-10-22T12:00:00Z"),
      7,
    );
    expect(resumo.periodo).toContain("7 dias");
    expect(
      chamadas
        .filter((c) => c.campo === "created_at")
        .every((c) => c.valor === "2026-10-15T12:00:00.000Z"),
    ).toBe(true);
    expect(chamadas.filter(c => c.campo === "created_at_ate_exclusivo")).toEqual(
      Array(4).fill({ campo: "created_at_ate_exclusivo", valor: "2026-10-22T12:00:00.000Z" }),
    );
    expect("faturamento" in resumo).toBe(false);
  });
});
