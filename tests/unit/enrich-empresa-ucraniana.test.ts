/**
 * A segunda guarda da empresa ucraniana, a de `enrichCompanyFromBrasilApi`.
 *
 * Sem ela o número também não iria à BrasilAPI (`normalizeCnpj` recusa o que
 * não tem 14 posições), mas a importação e o "enriquecer" manual marcariam a
 * empresa ucraniana com `enrichment_status='failed'` e "CNPJ inválido". O
 * efeito que este arquivo prende é esse: nada é gravado na empresa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

const lookupCnpj = vi.fn();
vi.mock("@/lib/brasil-api/client", () => ({
  createBrasilApiClient: () => ({ lookupCnpj }),
  mapBrasilApiToCompanyFields: () => ({}),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

import { enrichCompanyFromBrasilApi } from "@/lib/crm-b2b/enrich";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

function banco(pais: string) {
  const gravado: Array<{ tabela: string; patch: Record<string, unknown> }> = [];
  const cliente = {
    from: (tabela: string) => ({
      select: () => {
        const q = {
          eq: () => q,
          maybeSingle: async () =>
            tabela === "organizations"
              ? { data: { country: pais }, error: null }
              : {
                  data: { id: ID, cnpj: "14360570", normalized_cnpj: "14360570", enrichment_status: "pending" },
                  error: null,
                },
        };
        return q;
      },
      update: (patch: Record<string, unknown>) => {
        gravado.push({ tabela, patch });
        const q = {
          eq: () => q,
          is: () => q,
          select: () => ({ maybeSingle: async () => ({ data: { id: ID }, error: null }) }),
        };
        return q;
      },
    }),
  };
  return { supabase: cliente as unknown as SupabaseClient, gravado };
}

describe("enrichCompanyFromBrasilApi numa organização da Ucrânia", () => {
  it("sai com skipped e não grava nada na empresa", async () => {
    const { supabase, gravado } = banco("UA");
    const r = await enrichCompanyFromBrasilApi(supabase, { organizationId: ORG, companyId: ID });
    expect(r).toEqual({ status: "skipped" });
    expect(gravado).toEqual([]);
    expect(lookupCnpj).not.toHaveBeenCalled();
  });

  // Controle: o mesmo número numa org do Brasil É gravado como falha. Se o
  // dublê deixasse de registrar o UPDATE, o caso de cima passaria sem guarda.
  it("no Brasil, o mesmo número de 8 dígitos vira enriquecimento falho", async () => {
    const { supabase, gravado } = banco("BR");
    const r = await enrichCompanyFromBrasilApi(supabase, { organizationId: ORG, companyId: ID });
    expect(r.status).toBe("failed");
    expect(gravado).toHaveLength(1);
    expect(gravado[0]).toMatchObject({ tabela: "companies", patch: { enrichment_status: "failed" } });
  });
});
