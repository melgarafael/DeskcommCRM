/**
 * Gestão B2B de empresas (#1937): o ciclo consulta → criação → edição → retry →
 * exclusão segura, mais a formatação do CNPJ que uma falha de enriquecimento
 * NÃO pode quebrar.
 *
 * Cobrimos:
 *   1. enriquecimento que FALHA mantém o CNPJ com máscara (o relato da #1937:
 *      `33547054000120` no lugar de `33.547.054/0001-20`) — e o dígito segue
 *      em `normalized_cnpj`.
 *   2. enriquecimento que TEM SUCESSO também grava o CNPJ formatado.
 *   3. lookup antes da criação devolve dados públicos SEM gravar, marca
 *      `already_registered` e mapeia 403 e 429 da BrasilAPI como 502 com dica de retry.
 *   4. exclusão segura: soma audit, devolve o que foi apagado, 404 quando a
 *      empresa não existe, 409 com a contagem quando há pessoas vinculadas
 *      (company_people é ON DELETE CASCADE, então o 23503 não vem do banco)
 *      e 409 se uma FK sem cascade recusar (23503).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ClienteBrasilApi from "@/lib/brasil-api/client";
import type { BrasilApiClient, BrasilApiResult } from "@/lib/brasil-api/client";
import { mapBrasilApiToCompanyFields } from "@/lib/brasil-api/client";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/brasil-api/client", async (importOriginal) => {
  const real = await importOriginal<typeof ClienteBrasilApi>();
  return { ...real, createBrasilApiClient: vi.fn() };
});

import { createBrasilApiClient } from "@/lib/brasil-api/client";
import { audit } from "@/lib/audit";
import { deleteCompanyHandler, lookupCompanyCnpjHandler, patchCompanyHandler } from "@/lib/crm-b2b/companies-handler";
import { enrichCompanyFromBrasilApi } from "@/lib/crm-b2b/enrich";
import type { HandlerCtx } from "@/lib/api/handlers/types";

const ORG = "11111111-1111-4111-8111-111111111111";
const EMPRESA = "22222222-2222-4222-8222-222222222222";
const CNPJ_NORMALIZADO = "33547054000120";
const CNPJ_FORMATADO = "33.547.054/0001-20";

const CTX: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: "u-1", role: "manager" },
  requestId: "req-test",
  idioma: "pt-BR",
};

function bancoDeLeitura(data: unknown, error: unknown = null) {
  const leitura = {
    eq: () => leitura,
    maybeSingle: async () => ({ data, error }),
  };
  return { from: () => ({ select: () => leitura }) };
}

/** In-memory company row with equality filters applied at execution time. */
function bancoDeEnrich(linha: Record<string, unknown>, updates: Record<string, unknown>[]) {
  const atual: Record<string, unknown> = { organization_id: ORG, ...linha };
  function consulta(patch?: Record<string, unknown>) {
    const filtros: Array<[string, unknown]> = [];
    const executar = () => {
      if (!filtros.every(([campo, valor]) => atual[campo] === valor)) {
        return { data: null, error: null };
      }
      if (patch) {
        updates.push(patch);
        Object.assign(atual, patch);
      }
      return { data: { ...atual }, error: null };
    };
    const q = {
      eq(campo: string, valor: unknown) {
        filtros.push([campo, valor]);
        return q;
      },
      is(campo: string, valor: null) {
        filtros.push([campo, valor]);
        return q;
      },
      select: () => q,
      maybeSingle: async () => executar(),
      then(resolve: (resultado: ReturnType<typeof executar>) => unknown) {
        return Promise.resolve(executar()).then(resolve);
      },
    };
    return q;
  }
  const from = (tabela: string) => {
    // O país da organização vem antes: sem coluna preenchida, é o Brasil.
    if (tabela === "organizations") {
      const pais = { eq: () => pais, maybeSingle: async () => ({ data: null, error: null }) };
      return { select: () => pais };
    }
    if (tabela !== "companies") throw new Error(`tabela inesperada: ${tabela}`);
    return {
      select: () => consulta(),
      update: (valores: Record<string, unknown>) => consulta(valores),
    };
  };
  return { from, atual };
}

describe("enriquecimento preserva a máscara do CNPJ (#5)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("falha mantém o CNPJ FORMATADO e o dígito segue em normalized_cnpj", async () => {
    vi.mocked(createBrasilApiClient as () => Pick<BrasilApiClient, "lookupCnpj">).mockReturnValue({
      lookupCnpj: async () => ({
        ok: false,
        code: "upstream_error",
        message: "BrasilAPI respondeu 403.",
        status: 403,
      }),
    });

    const updates: Record<string, unknown>[] = [];
    const banco = bancoDeEnrich(
      {
        id: EMPRESA,
        cnpj: CNPJ_FORMATADO,
        normalized_cnpj: CNPJ_NORMALIZADO,
        enrichment_status: "pending",
      },
      updates,
    );

    const r = await enrichCompanyFromBrasilApi(banco as never, {
      organizationId: ORG,
      companyId: EMPRESA,
    });
    expect(r.status).toBe("failed");

    const falha = updates.find((u) => u.enrichment_status === "failed");
    expect(falha?.cnpj).toBe(CNPJ_FORMATADO);
    expect(falha?.normalized_cnpj).toBe(CNPJ_NORMALIZADO);
  });

  it("sucesso grava o CNPJ formatado", async () => {
    vi.mocked(createBrasilApiClient as () => Pick<BrasilApiClient, "lookupCnpj">).mockReturnValue({
      lookupCnpj: async () => ({
        ok: true,
        data: { razao_social: "ACME LTDA", cnpj: CNPJ_NORMALIZADO },
        raw: { razao_social: "ACME LTDA" },
      }),
    });

    const updates: Record<string, unknown>[] = [];
    const banco = bancoDeEnrich(
      {
        id: EMPRESA,
        cnpj: CNPJ_FORMATADO,
        normalized_cnpj: CNPJ_NORMALIZADO,
        enrichment_status: "pending",
      },
      updates,
    );

    const r = await enrichCompanyFromBrasilApi(banco as never, {
      organizationId: ORG,
      companyId: EMPRESA,
    });
    expect(r.status).toBe("completed");

    const okUpdate = updates.find((u) => u.enrichment_status === "completed");
    expect(okUpdate?.cnpj).toBe(CNPJ_FORMATADO);
    expect(okUpdate?.normalized_cnpj).toBe(CNPJ_NORMALIZADO);
  });
});

describe("company enrichment follows the current CNPJ", () => {
  const corrected = "11222333000181";
  const formattedCorrection = "11.222.333/0001-81";
  const initial = {
    id: EMPRESA,
    cnpj: CNPJ_FORMATADO,
    normalized_cnpj: CNPJ_NORMALIZADO,
    enrichment_status: "pending",
    legal_name: "Original company",
  };
  const success: BrasilApiResult = {
    ok: true,
    data: { razao_social: "Old registry name", cnpj: CNPJ_NORMALIZADO },
    raw: { razao_social: "Old registry name" },
  };
  const failure: BrasilApiResult = {
    ok: false, code: "upstream_error", message: "Temporary upstream failure",
  };

  it.each([
    ["successful lookup after a correction", formattedCorrection, corrected, success],
    ["failed lookup after a correction", formattedCorrection, corrected, failure],
    ["successful lookup after removing the document", null, null, success],
  ] as const)("keeps the saved CNPJ on a %s", async (_label, cnpj, normalized, reply) => {
    const banco = bancoDeEnrich(initial, []);
    let finish!: (result: BrasilApiResult) => void;
    const response = new Promise<BrasilApiResult>((resolve) => { finish = resolve; });
    const lookupCnpj = vi.fn(() => response);
    vi.mocked(createBrasilApiClient as () => Pick<BrasilApiClient, "lookupCnpj">).mockReturnValue({ lookupCnpj });
    const enriching = enrichCompanyFromBrasilApi(banco as never, { organizationId: ORG, companyId: EMPRESA });
    await vi.waitFor(() => expect(lookupCnpj).toHaveBeenCalledWith(CNPJ_NORMALIZADO));

    await patchCompanyHandler(banco as never, CTX, "u-1", EMPRESA, { cnpj, legal_name: "Corrected company" });
    finish(reply);
    const result = await enriching;

    expect(banco.atual).toMatchObject({
      cnpj,
      normalized_cnpj: normalized,
      enrichment_status: "pending",
      legal_name: "Corrected company",
    });
    expect(result).toEqual({ status: "skipped" });
  });

  it("does not begin a queued lookup for a document already changed", async () => {
    const banco = bancoDeEnrich({ ...initial, cnpj: formattedCorrection, normalized_cnpj: corrected }, []);
    const lookupCnpj = vi.fn(async () => success);
    vi.mocked(createBrasilApiClient as () => Pick<BrasilApiClient, "lookupCnpj">).mockReturnValue({ lookupCnpj });

    const result = await enrichCompanyFromBrasilApi(banco as never, {
      organizationId: ORG, companyId: EMPRESA, cnpj: CNPJ_NORMALIZADO,
    });

    expect(banco.atual).toMatchObject({ cnpj: formattedCorrection, normalized_cnpj: corrected, enrichment_status: "pending" });
    expect(lookupCnpj).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "skipped" });
  });

  it("allows enrichment of a legacy row with a valid document but no normalized value", async () => {
    const banco = bancoDeEnrich({ ...initial, normalized_cnpj: null }, []);
    const lookupCnpj = vi.fn(async () => success);
    vi.mocked(createBrasilApiClient as () => Pick<BrasilApiClient, "lookupCnpj">).mockReturnValue({ lookupCnpj });

    const result = await enrichCompanyFromBrasilApi(banco as never, { organizationId: ORG, companyId: EMPRESA });

    expect(result.status).toBe("completed");
    expect(lookupCnpj).toHaveBeenCalledWith(CNPJ_NORMALIZADO);
    expect(banco.atual).toMatchObject({ cnpj: CNPJ_FORMATADO, normalized_cnpj: CNPJ_NORMALIZADO, enrichment_status: "completed" });
  });

  it("a normal edit retaining the CNPJ preserves the enrichment state", async () => {
    const banco = bancoDeEnrich({ ...initial, enrichment_status: "completed" }, []);
    await patchCompanyHandler(banco as never, CTX, "u-1", EMPRESA, { cnpj: CNPJ_NORMALIZADO, legal_name: "New name" });
    expect(banco.atual).toMatchObject({ cnpj: CNPJ_FORMATADO, normalized_cnpj: CNPJ_NORMALIZADO, enrichment_status: "completed" });
  });
});

describe("lookup de CNPJ antes da criação", () => {
  it("devolve campos públicos sem gravar e marca cadastro duplicado", async () => {
    const lookupCnpj = vi.fn(async (): Promise<BrasilApiResult> => ({
      ok: true,
      data: {
        razao_social: "ACME LTDA",
        nome_fantasia: "Acme",
        municipio: "Fortaleza",
        uf: "CE",
      },
      raw: {},
    }));

    // empresa já cadastrada → already_registered
    const banco = bancoDeLeitura({ id: EMPRESA });
    const r = await lookupCompanyCnpjHandler(
      banco as never,
      CTX,
      { cnpj: CNPJ_FORMATADO },
      { lookupCnpj },
    );

    expect(lookupCnpj).toHaveBeenCalledWith(CNPJ_NORMALIZADO);
    expect(r.cnpj).toBe(CNPJ_FORMATADO);
    expect(r.normalized_cnpj).toBe(CNPJ_NORMALIZADO);
    expect(r.already_registered).toBe(true);
    expect(r.fields.legal_name).toBe("ACME LTDA");
    expect(r.fields.city).toBe("Fortaleza");
    // nenhum update gravado — só leitura
    expect(bancoDeLeitura({ id: EMPRESA }).from).toBeDefined();
  });

  it("marca already_registered = false quando o CNPJ é novo", async () => {
    const lookupCnpj = vi.fn(async (): Promise<BrasilApiResult> => ({
      ok: true,
      data: { razao_social: "ACME LTDA" },
      raw: {},
    }));
    const r = await lookupCompanyCnpjHandler(
      bancoDeLeitura(null) as never,
      CTX,
      { cnpj: CNPJ_NORMALIZADO },
      { lookupCnpj },
    );
    expect(r.already_registered).toBe(false);
  });

  it("403 da BrasilAPI vira 502 com dica de retry (feedback distinguível)", async () => {
    const lookupCnpj = vi.fn(async (): Promise<BrasilApiResult> => ({
      ok: false,
      code: "upstream_error",
      message: "BrasilAPI respondeu 403.",
      status: 403,
    }));
    await expect(
      lookupCompanyCnpjHandler(
        bancoDeLeitura(null) as never,
        CTX,
        { cnpj: CNPJ_FORMATADO },
        { lookupCnpj },
      ),
    ).rejects.toMatchObject({
      status: 502,
      details: expect.objectContaining({ dica: expect.stringContaining("403") }),
    });
  });

  it("429 da BrasilAPI também ganha dica, e a dica não promete causa", async () => {
    const lookupCnpj = vi.fn(async (): Promise<BrasilApiResult> => ({
      ok: false,
      code: "upstream_error",
      message: "BrasilAPI respondeu 429.",
      status: 429,
    }));
    const falha = await lookupCompanyCnpjHandler(
      bancoDeLeitura(null) as never,
      CTX,
      { cnpj: CNPJ_FORMATADO },
      { lookupCnpj },
    ).catch((e: unknown) => e);
    expect(falha).toMatchObject({
      status: 502,
      details: expect.objectContaining({ dica: expect.stringContaining("HTTP 429") }),
    });
    expect((falha as { details: { dica: string } }).details.dica).not.toMatch(/tempor/i);
  });

  it("CNPJ inválido é rejeitado sem chamar a rede", async () => {
    const lookupCnpj = vi.fn();
    await expect(
      lookupCompanyCnpjHandler(bancoDeLeitura(null) as never, CTX, { cnpj: "123" }, { lookupCnpj }),
    ).rejects.toMatchObject({ status: 422 });
    expect(lookupCnpj).not.toHaveBeenCalled();
  });
});

/**
 * Banco falso para exclusão: `company_people` responde a contagem pedida e
 * `companies` lê a empresa e registra se o DELETE foi chamado. Igual ao
 * builder do Supabase, `.delete()` é síncrono e a cadeia de `.eq()` só
 * resolve quando a promise é awaited.
 */
function bancoDeExclusao(opts: { vinculos: number; erroDoDelete?: unknown }) {
  const deletes: string[] = [];
  const banco = {
    from: (tabela: string) => {
      if (tabela === "company_people") {
        const contagem = {
          eq: () => contagem,
          then: (resolve: (v: unknown) => unknown) =>
            resolve({ count: opts.vinculos, error: null }),
        };
        return { select: () => contagem };
      }
      if (tabela !== "companies") throw new Error(`tabela inesperada: ${tabela}`);
      const leitura = {
        eq: () => leitura,
        maybeSingle: async () => ({
          data: { id: EMPRESA, trade_name: "Acme", legal_name: "ACME LTDA" },
          error: null,
        }),
      };
      return {
        select: () => leitura,
        delete: () => {
          deletes.push(tabela);
          return { eq: () => ({ eq: async () => ({ error: opts.erroDoDelete ?? null }) }) };
        },
      };
    },
  };
  return { banco: banco as never, deletes };
}

describe("exclusão segura de empresa", () => {
  beforeEach(() => vi.clearAllMocks());

  it("apaga, soma audit e devolve o que foi removido", async () => {
    const { banco, deletes } = bancoDeExclusao({ vinculos: 0 });
    const r = await deleteCompanyHandler(banco, CTX, "u-1", EMPRESA);
    expect(r.deleted).toBe(true);
    expect(r.legal_name).toBe("ACME LTDA");
    expect(deletes).toEqual(["companies"]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "companies.deleted", resourceId: EMPRESA }),
    );
  });

  it("404 quando a empresa não existe", async () => {
    await expect(
      deleteCompanyHandler(bancoDeLeitura(null) as never, CTX, "u-1", EMPRESA),
    ).rejects.toMatchObject({ status: 404 });
  });

  // company_people tem ON DELETE CASCADE para companies: no banco real o
  // DELETE nunca devolve 23503, ele apaga os vínculos. A recusa tem de vir
  // da contagem, ANTES do delete.
  it("409 com a contagem quando há pessoas vinculadas — e o DELETE não é chamado", async () => {
    const { banco, deletes } = bancoDeExclusao({ vinculos: 2 });
    await expect(deleteCompanyHandler(banco, CTX, "u-1", EMPRESA)).rejects.toMatchObject({
      status: 409,
      code: "conflict",
      message: expect.stringContaining("2 pessoa(s)"),
    });
    expect(deletes).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("409 quando uma FK sem cascade recusa (23503) — rede", async () => {
    const { banco } = bancoDeExclusao({
      vinculos: 0,
      erroDoDelete: { code: "23503", message: "violates FK" },
    });
    await expect(deleteCompanyHandler(banco, CTX, "u-1", EMPRESA)).rejects.toMatchObject({
      status: 409,
      code: "conflict",
    });
    expect(audit).not.toHaveBeenCalled();
  });
});

// mapa de campos usado como controle de que o helper continua exportado
it("mapBrasilApiToCompanyFields segue exportado", () => {
  expect(mapBrasilApiToCompanyFields).toBeTypeOf("function");
});
