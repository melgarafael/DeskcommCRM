/**
 * A guarda de `enrichCompanyFromBrasilApi` para país com registro próprio.
 *
 * Quem chega aqui sem passar pela guarda do handler são a importação e o
 * enriquecimento manual. Sem ela, a empresa ucraniana seria gravada com
 * enriquecimento falho ("CNPJ inválido").
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const lookupCnpj = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brasil-api/client", () => ({
  createBrasilApiClient: () => ({ lookupCnpj }),
  mapBrasilApiToCompanyFields: vi.fn(() => ({})),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

import { enrichCompanyFromBrasilApi } from "@/lib/crm-b2b/enrich";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

function banco(pais: string, numero: string) {
  const gravado: Array<Record<string, unknown>> = [];
  const empresa = { id: ID, cnpj: numero, normalized_cnpj: numero, enrichment_status: null };
  const cliente = {
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        is: () => q,
        update: (d: Record<string, unknown>) => {
          gravado.push(d);
          return q;
        },
        maybeSingle: async () => ({
          data: tabela === "organizations" ? { country: pais } : empresa,
          error: null,
        }),
      };
      return q;
    },
  };
  return { cliente: cliente as unknown as SupabaseClient, gravado };
}

beforeEach(() => vi.clearAllMocks());

describe("enriquecimento de empresa por país", () => {
  it.each(["12345678", "1234567890"])(
    "empresa ucraniana (%s) sai como `skipped`, sem gravar nem consultar",
    async (numero) => {
      const { cliente, gravado } = banco("UA", numero);
      const r = await enrichCompanyFromBrasilApi(cliente, { organizationId: ORG, companyId: ID });
      expect(r).toEqual({ status: "skipped" });
      expect(gravado).toEqual([]);
      expect(lookupCnpj).not.toHaveBeenCalled();
    },
  );

  it("controle: no Brasil o mesmo número grava a falha, então o dublê enxerga a gravação", async () => {
    const { cliente, gravado } = banco("BR", "12345678");
    const r = await enrichCompanyFromBrasilApi(cliente, { organizationId: ORG, companyId: ID });
    expect(r.status).toBe("failed");
    expect(gravado).toHaveLength(1);
  });
});
