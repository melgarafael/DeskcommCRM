import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createSupabaseAdminClient } from "./engine";

/**
 * #5410 — o adaptador REST do motor (cron, entrada, relógio) entrega a nota de
 * chance de compra. O dublê só devolve `crm_lead_scores` quando o select PEDE o
 * embed, como o PostgREST: sem ele, a regra pela nota respondia sempre `false`.
 * O caminho com banco de verdade está em
 * `tests/invariants/followup-condicao-pela-nota-5410.test.ts`.
 */
function dubleComNota(embed: unknown): SupabaseClient {
  return {
    from(tabela: string) {
      let colunas = "";
      const cadeia = {
        select(c: string) {
          colunas = c;
          return cadeia;
        },
        eq: () => cadeia,
        order: () => cadeia,
        limit: () => cadeia,
        async maybeSingle() {
          if (tabela === "contacts") return { data: { name: "Ana", tags: [] }, error: null };
          const lead: Record<string, unknown> = { stage_id: "s1", tags: [], custom_fields: {}, lost_reason: null };
          if (colunas.includes("crm_lead_scores(")) lead.crm_lead_scores = embed;
          return { data: lead, error: null };
        },
      };
      return cadeia;
    },
  } as unknown as SupabaseClient;
}

describe("createSupabaseAdminClient.loadLeadFacts lê a nota (#5410)", () => {
  it("embed 1:1 como objeto → número e faixa", async () => {
    const fatos = await createSupabaseAdminClient(
      dubleComNota({ ai_probability: 72, ai_probability_band: "quente" }),
    ).loadLeadFacts("org", "contato", "funil");
    expect(fatos.ai_probability).toBe(72);
    expect(fatos.ai_probability_band).toBe("quente");
  });

  it("embed como lista (PostgREST antigo) → o primeiro item", async () => {
    const fatos = await createSupabaseAdminClient(
      dubleComNota([{ ai_probability: 30, ai_probability_band: "frio" }]),
    ).loadLeadFacts("org", "contato", null);
    expect(fatos.ai_probability).toBe(30);
    expect(fatos.ai_probability_band).toBe("frio");
  });

  it("lead sem nota → null, nunca zero", async () => {
    const fatos = await createSupabaseAdminClient(dubleComNota(null)).loadLeadFacts("org", "contato", null);
    expect(fatos.ai_probability).toBeNull();
    expect(fatos.ai_probability_band).toBeNull();
  });
});
