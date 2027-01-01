/**
 * Criar, editar e consultar empresa numa organização da Ucrânia: confere o
 * documento do tipo escolhido e NUNCA manda o número à BrasilAPI (o РНОКПП é
 * dado pessoal de um cidadão ucraniano).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/crm-b2b/enrich", () => ({ enrichCompanyFromBrasilApi: vi.fn() }));

import type { HandlerCtx } from "@/lib/api/handlers/types";
import {
  createCompanyHandler,
  lookupCompanyCnpjHandler,
  patchCompanyHandler,
} from "@/lib/crm-b2b/companies-handler";
import { enrichCompanyFromBrasilApi } from "@/lib/crm-b2b/enrich";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const CTX: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: ID, role: "manager" },
  requestId: "req-ua",
  idioma: "pt-BR",
};

function banco(atual: Record<string, unknown> = {}, pais = "UA") {
  const gravado: Array<Record<string, unknown>> = [];
  const cliente = {
    from: (tabela: string) => ({
      select: (colunas: string) => {
        const q = {
          eq: () => q,
          maybeSingle: async () => {
            if (tabela === "organizations") return { data: { country: pais }, error: null };
            // A busca de duplicata pede só `id`; a da edição pede o documento atual.
            return { data: colunas === "id" ? null : atual, error: null };
          },
        };
        return q;
      },
      insert: (d: Record<string, unknown>) => {
        gravado.push(d);
        return {
          select: () => ({ single: async () => ({ data: { id: ID, ...d }, error: null }) }),
        };
      },
      update: (d: Record<string, unknown>) => {
        gravado.push(d);
        const q = {
          eq: () => q,
          // A trava de concorrência da troca de número filtra pelo valor anterior.
          is: () => q,
          select: () => ({ maybeSingle: async () => ({ data: { id: ID, ...d }, error: null }) }),
        };
        return q;
      },
    }),
  };
  return { cliente: cliente as unknown as SupabaseClient, gravado };
}

beforeEach(() => vi.clearAllMocks());

describe("empresa em organização ucraniana", () => {
  it("cria FOP com РНОКПП, sem máscara e sem enriquecimento", async () => {
    const { cliente, gravado } = banco();
    await createCompanyHandler(cliente, CTX, ID, {
      trade_name: "ФОП Тест",
      cnpj: "1759013776",
      legal_nature: "sole_proprietor",
    });
    expect(gravado[0]).toMatchObject({
      cnpj: "1759013776",
      normalized_cnpj: "1759013776",
      legal_nature: "sole_proprietor",
    });
    expect(enrichCompanyFromBrasilApi).not.toHaveBeenCalled();
  });

  it("recusa РНОКПП em pessoa jurídica", async () => {
    const { cliente, gravado } = banco();
    await expect(
      createCompanyHandler(cliente, CTX, ID, { cnpj: "1759013776", legal_nature: "legal_entity" }),
    ).rejects.toMatchObject({ status: 422 });
    expect(gravado).toHaveLength(0);
  });

  it("mudar só o tipo reconfere o número já gravado", async () => {
    const { cliente, gravado } = banco({
      legal_nature: "legal_entity",
      normalized_cnpj: "32855961",
    });
    await expect(
      patchCompanyHandler(cliente, CTX, ID, ID, { legal_nature: "sole_proprietor" }),
    ).rejects.toMatchObject({ status: 422 });
    expect(gravado).toHaveLength(0);
  });

  it("mudar só o número confere pelo tipo já gravado", async () => {
    const { cliente, gravado } = banco({ legal_nature: "sole_proprietor", normalized_cnpj: null });
    await patchCompanyHandler(cliente, CTX, ID, ID, { cnpj: "1759013776" });
    expect(gravado[0]).toMatchObject({ normalized_cnpj: "1759013776" });
  });

  it("texto da BrasilAPI em legal_nature não vale como tipo", async () => {
    const { cliente, gravado } = banco({ legal_nature: "Sociedade Empresária Limitada" });
    await patchCompanyHandler(cliente, CTX, ID, ID, { cnpj: "1759013776" });
    expect(gravado[0]).toMatchObject({ normalized_cnpj: "1759013776" });
  });

  it("no Brasil o pedido não troca a natureza jurídica da BrasilAPI", async () => {
    const { cliente, gravado } = banco({}, "BR");
    await createCompanyHandler(cliente, CTX, ID, { trade_name: "A", legal_nature: "individual" });
    await patchCompanyHandler(cliente, CTX, ID, ID, { trade_name: "B", legal_nature: "individual" });
    expect(gravado).toHaveLength(2);
    for (const linha of gravado) expect(linha).not.toHaveProperty("legal_nature");
  });

  it.each(["BR", "PT", null])("país %s: o texto da BrasilAPI de volta no pedido não reprova", async (pais) => {
    // Uma integração que lê a empresa e devolve o objeto inteiro manda esse texto.
    const legal_nature = "Sociedade Empresária Limitada";
    const { cliente, gravado } = banco({}, pais as string);
    await createCompanyHandler(cliente, CTX, ID, { trade_name: "A", legal_nature });
    await patchCompanyHandler(cliente, CTX, ID, ID, { trade_name: "B", legal_nature });
    expect(gravado.map((linha) => linha.trade_name)).toEqual(["A", "B"]);
    for (const linha of gravado) expect(linha).not.toHaveProperty("legal_nature");
  });

  it("na Ucrânia, tipo desconhecido é recusado ao criar e ao editar", async () => {
    const legal_nature = "Sociedade Empresária Limitada";
    const { cliente, gravado } = banco();
    const recusa = { status: 422, message: "Tipo de empresa inválido." };
    await expect(
      createCompanyHandler(cliente, CTX, ID, { trade_name: "A", legal_nature }),
    ).rejects.toMatchObject(recusa);
    await expect(
      patchCompanyHandler(cliente, CTX, ID, ID, { trade_name: "B", legal_nature }),
    ).rejects.toMatchObject(recusa);
    expect(gravado).toHaveLength(0);
  });

  it("a consulta à BrasilAPI é recusada antes de sair o número", async () => {
    const lookupCnpj = vi.fn();
    await expect(
      lookupCompanyCnpjHandler(banco().cliente, CTX, { cnpj: "11222333000181" }, { lookupCnpj }),
    ).rejects.toMatchObject({ status: 422 });
    expect(lookupCnpj).not.toHaveBeenCalled();
  });
});
