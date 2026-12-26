// @vitest-environment node
//
// A FATURAÇÃO DO NEGÓCIO (#6420, fatia 1): «Faturar a: pessoa ou empresa».
//
// O caso medido: a pessoa compra em nome da empresa dela; a fatura sai com a
// firma, o NIF/NIPC e a morada fiscal da empresa, e a entrega vai para a
// morada da pessoa. Antes disto o negócio não tinha onde guardar isso.
//
// O que esta prova cobre:
//  - o schema do negócio aceita o recorte de faturação (create e PATCH) e
//    recusa destino fora de `contact`/`company`;
//  - com país PT, o NIF é validado pelo perfil do país (`DOCUMENTO_PT.valida`,
//    a régua do contato desde a #1033): NIF inválido é 422 com a frase clara,
//    e nada é gravado; o rótulo de tela é «NIF/NIPC» (nunca «CNPJ»);
//  - a morada de faturação é separada da de entrega: desmarcar «igual à de
//    entrega» exige a morada fiscal, e marcá-la não exige;
//  - com país BR, o comportamento de hoje não muda (sem régua de documento no
//    negócio), e o rótulo segue o do perfil (CNPJ);
//  - ida e volta: o que o handler grava nas colunas `billing_*` é lido de volta
//    pelo `getLeadHandler`.

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createLeadSchema,
  updateLeadSchema,
} from "@/lib/schemas/leads";
import {
  faturacaoParaOFormulario,
  faturacaoParaOPatch,
  rotuloDoNumeroFiscal,
  validarFaturacaoDoNegocio,
} from "@/lib/leads/faturacao";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";
import { traduzir } from "@/lib/i18n/dicionario";
import { montaPayloadDoClone, type OrigemParaClonar } from "@/lib/leads/clonar-para-funil";
import { CAMPOS_DE_FATURACAO } from "@/lib/leads/faturacao";
import { COLUNAS_DA_ORIGEM } from "@/lib/leads/transfere-para-o-funil";

type Linha = Record<string, unknown>;

const ORG_PT = "11111111-1111-4111-8111-111111111111";
const ORG_BR = "22222222-2222-4222-8222-222222222222";
const PIPELINE_PT = "33333333-3333-4333-8333-333333333331";
const PIPELINE_BR = "33333333-3333-4333-8333-333333333332";
const ETAPA_PT = "44444444-4444-4444-8444-444444444441";
const ETAPA_BR = "44444444-4444-4444-8444-444444444442";
const LEAD_PT = "55555555-5555-4555-8555-555555555551";
const LEAD_BR = "55555555-5555-4555-8555-555555555552";
const ATENDENTE_PT = "66666666-6666-4666-8666-666666666661";
const ATENDENTE_BR = "66666666-6666-4666-8666-666666666662";

/** NIF português válido (dígito de controlo 9), pela régua do perfil PT. */
const NIF_VALIDO = "123456789";
const NIF_INVALIDO = "123456780";

const tabelas: Record<string, Linha[]> = {};
const escritas: { tabela: string; tipo: "insert" | "update"; valores: Linha }[] = [];

function reiniciaBanco() {
  tabelas.organizations = [
    { id: ORG_PT, currency: "EUR", country: "PT" },
    { id: ORG_BR, currency: "BRL", country: "BR" },
  ];
  tabelas.crm_stages = [
    { id: ETAPA_PT, pipeline_id: PIPELINE_PT, organization_id: ORG_PT },
    { id: ETAPA_BR, pipeline_id: PIPELINE_BR, organization_id: ORG_BR },
  ];
  tabelas.user_organizations = [
    { user_id: ATENDENTE_PT, organization_id: ORG_PT, role: "agent", revoked_at: null },
    { user_id: ATENDENTE_BR, organization_id: ORG_BR, role: "agent", revoked_at: null },
  ];
  tabelas.platform_config = [{ chave: "MODULO_FATURACAO_DO_NEGOCIO", valor: "ligado" }];
  tabelas.crm_leads = [
    {
      id: LEAD_PT,
      organization_id: ORG_PT,
      pipeline_id: PIPELINE_PT,
      stage_id: ETAPA_PT,
      contact_id: null,
      owner_user_id: null,
      owner_agent_id: null,
      owner_kind: null,
      title: "Negócio Portugal",
      tags: [],
      custom_fields: {},
      billing_to: null,
      billing_company_name: null,
      billing_tax_id: null,
      billing_address: null,
      billing_address_same_as_delivery: true,
    },
    {
      id: LEAD_BR,
      organization_id: ORG_BR,
      pipeline_id: PIPELINE_BR,
      stage_id: ETAPA_BR,
      contact_id: null,
      owner_user_id: null,
      owner_agent_id: null,
      owner_kind: null,
      title: "Negócio Brasil",
      tags: [],
      custom_fields: {},
      billing_to: null,
      billing_company_name: null,
      billing_tax_id: null,
      billing_address: null,
      billing_address_same_as_delivery: true,
    },
  ];
  escritas.length = 0;
}

/** Consulta encadeável que aplica de fato os filtros `.eq`/`.is` e PERSISTE a escrita (ida e volta). */
function consulta(tabela: string) {
  const filtros: [string, unknown][] = [];
  let escrita: { tipo: "insert" | "update"; valores: Linha } | null = null;
  const linhas = () =>
    (tabelas[tabela] ?? []).filter((l) => filtros.every(([c, v]) => (l[c] ?? null) === v));
  const resolve = async () => {
    if (escrita?.tipo === "insert") {
      const lista = tabelas[tabela] ?? [];
      const nova = { id: `lead-${tabela}-${lista.length}`, ...escrita.valores };
      lista.push(nova);
      tabelas[tabela] = lista;
      escritas.push({ tabela, ...escrita });
      return { data: nova, error: null };
    }
    if (escrita?.tipo === "update") {
      const alvo = linhas()[0];
      if (!alvo) return { data: null, error: null };
      Object.assign(alvo, escrita.valores);
      escritas.push({ tabela, ...escrita });
      return { data: alvo, error: null };
    }
    // `.in(ids)` (lista) é usado por algumas leituras: o primeiro filtro pode ser uma lista.
    // `modulosLigados` lê `platform_config`/`modulos_instalados` esperando um ARRAY.
    const data =
      tabela === "platform_config" || tabela === "modulos_instalados"
        ? linhas()
        : (linhas()[0] ?? null);
    return { data, error: null };
  };
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
    is: (c: string, v: unknown) => (filtros.push([c, v]), q),
    in: (c: string, vs: unknown[]) => {
      const atuais = tabelas[tabela] ?? [];
      const achados = atuais.filter((l) => vs.includes(l[c]));
      // resolve inicial usa `linhas()`; `in` é só para leituras de apoio aqui.
      void achados;
      return q;
    },
    order: () => q,
    limit: () => q,
    insert: (valores: Linha) => ((escrita = { tipo: "insert", valores }), q),
    update: (valores: Linha) => ((escrita = { tipo: "update", valores }), q),
    maybeSingle: resolve,
    single: resolve,
    then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
      resolve().then(onFulfilled, onRejected),
  };
  return q;
}

const banco = {
  from: (t: string) => consulta(t),
  rpc: () => Promise.resolve({ error: null }),
};

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/atendimento/origem", () => ({ observeServiceOrigin: async () => "humano" }));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
  stageChangeReason: () => "movido",
}));

import { createLeadHandler, getLeadHandler, updateLeadHandler } from "@/app/api/v1/leads/_handler";

const ctxPt = {
  organization_id: ORG_PT,
  actor: { type: "user" as const, id: ATENDENTE_PT },
  requestId: "req-pt",
};
const ctxBr = {
  organization_id: ORG_BR,
  actor: { type: "user" as const, id: ATENDENTE_BR },
  requestId: "req-br",
};

const novoPt = (extra: Linha = {}) =>
  ({
    pipeline_id: PIPELINE_PT,
    stage_id: ETAPA_PT,
    title: "Negócio novo",
    tags: [],
    source: "manual",
    ...extra,
  }) as never;

const novoBr = (extra: Linha = {}) =>
  ({
    pipeline_id: PIPELINE_BR,
    stage_id: ETAPA_BR,
    title: "Negócio novo",
    tags: [],
    source: "manual",
    ...extra,
  }) as never;

const escritasDeLeads = () => escritas.filter((e) => e.tabela === "crm_leads");
const leadGravado = () => {
  const [l] = escritasDeLeads();
  if (!l) throw new Error("nenhuma escrita em crm_leads");
  return l;
};

const faturamentoValido = {
  billing_to: "company" as const,
  billing_company_name: "Oficina Aurora, Lda.",
  billing_tax_id: NIF_VALIDO,
  billing_address: "Rua do Comércio 12, 1100-123 Lisboa",
  billing_address_same_as_delivery: false,
};

beforeEach(() => {
  reiniciaBanco();
});

describe("schema do negócio — o recorte de faturação", () => {
  it("createLeadSchema aceita o destino e os dados fiscais da empresa", () => {
    const r = createLeadSchema.safeParse({
      pipeline_id: PIPELINE_PT,
      stage_id: ETAPA_PT,
      title: "Negócio",
      ...faturamentoValido,
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.billing_to).toBe("company");
      expect(r.data.billing_company_name).toBe("Oficina Aurora, Lda.");
      expect(r.data.billing_tax_id).toBe(NIF_VALIDO);
      expect(r.data.billing_address_same_as_delivery).toBe(false);
    }
  });

  it("updateLeadSchema aceita só um campo de faturação (PATCH parcial)", () => {
    const r = updateLeadSchema.safeParse({ billing_to: "contact" });
    expect(r.success).toBe(true);
  });

  it("recusa destino fora de contact/company", () => {
    const r = updateLeadSchema.safeParse({ billing_to: "outro" });
    expect(r.success).toBe(false);
  });

  it("o formulário lê o gravado e monta o patch sem perder a morada separada", () => {
    const valores = faturacaoParaOFormulario(faturamentoValido);
    expect(valores).toEqual({
      billing_to: "company",
      billing_company_name: "Oficina Aurora, Lda.",
      billing_tax_id: NIF_VALIDO,
      billing_address: "Rua do Comércio 12, 1100-123 Lisboa",
      billing_address_same_as_delivery: false,
    });
    const patch = faturacaoParaOPatch(valores);
    expect(patch).toMatchObject(faturamentoValido);
  });

  it("voltar para «o próprio contato» limpa os dados da empresa no patch", () => {
    const patch = faturacaoParaOPatch({
      billing_to: "contact",
      billing_company_name: "Oficina Aurora, Lda.",
      billing_tax_id: NIF_VALIDO,
      billing_address: "Rua X",
      billing_address_same_as_delivery: false,
    });
    expect(patch).toEqual({
      billing_to: "contact",
      billing_company_name: null,
      billing_tax_id: null,
      billing_address: null,
      billing_address_same_as_delivery: true,
    });
  });
});

describe("rótulo e régua do documento pelo perfil do país", () => {
  it("PT: o rótulo é o do perfil do país (NIPC), nunca um vocabulário fixo", () => {
    expect(rotuloDoNumeroFiscal(perfilDoPais("PT"))).toBe("NIPC");
  });

  it("BR: o rótulo é o do perfil do país (CNPJ)", () => {
    expect(rotuloDoNumeroFiscal(perfilDoPais("BR"))).toBe("CNPJ");
  });

  it("PT: o NIF válido passa e o inválido é recusado pelo perfil", () => {
    const perfil = perfilDoPais("PT");
    expect(validarFaturacaoDoNegocio(perfil, faturamentoValido)).toBeNull();
    expect(
      validarFaturacaoDoNegocio(perfil, { ...faturamentoValido, billing_tax_id: NIF_INVALIDO }),
    ).toEqual({ campo: "billing_tax_id", mensagem: "NIPC inválido" });
  });

  it("BR: a recusa do número usa o rótulo do perfil (CNPJ), não NIF/NIPC", () => {
    const perfil = perfilDoPais("BR");
    expect(
      validarFaturacaoDoNegocio(perfil, { ...faturamentoValido, billing_tax_id: "" }),
    ).toEqual({
      campo: "billing_tax_id",
      mensagem: "Informe o CNPJ da empresa para faturar à empresa.",
    });
  });

  it("BR: o mesmo NIF inválido em PT passa — o comportamento de hoje não muda", () => {
    const perfil = perfilDoPais("BR");
    expect(
      validarFaturacaoDoNegocio(perfil, {
        ...faturamentoValido,
        billing_tax_id: "00.000.000/0000-00",
      }),
    ).toBeNull();
  });

  it("empresa exige razão social e número fiscal; endereço fiscal só quando difere da entrega", () => {
    const perfil = perfilDoPais("PT");
    expect(
      validarFaturacaoDoNegocio(perfil, { ...faturamentoValido, billing_company_name: "  " }),
    ).toEqual({
      campo: "billing_company_name",
      mensagem: "Informe a razão social da empresa para faturar à empresa.",
    });
    expect(
      validarFaturacaoDoNegocio(perfil, { ...faturamentoValido, billing_tax_id: "" }),
    ).toEqual({
      campo: "billing_tax_id",
      mensagem: "Informe o NIPC da empresa para faturar à empresa.",
    });
    expect(
      validarFaturacaoDoNegocio(perfil, { ...faturamentoValido, billing_address: null }),
    ).toEqual({ campo: "billing_address", mensagem: "Informe o endereço fiscal da empresa." });
    expect(
      validarFaturacaoDoNegocio(perfil, {
        ...faturamentoValido,
        billing_address: null,
        billing_address_same_as_delivery: true,
      }),
    ).toBeNull();
  });

  it("faturar ao próprio contato não exige nada (o caminho de hoje)", () => {
    expect(
      validarFaturacaoDoNegocio(perfilDoPais("PT"), { billing_to: "contact" }),
    ).toBeNull();
  });
});

describe("handler — empresa em Portugal (país PT)", () => {
  it("recusa o NIF inválido com 422 e a frase clara; nada é gravado", async () => {
    await expect(
      createLeadHandler(banco as never, ctxPt, novoPt({ ...faturamentoValido, billing_tax_id: NIF_INVALIDO })),
    ).rejects.toMatchObject({
      status: 422,
      code: "validation_failed",
      message: "NIPC inválido",
    });
    expect(escritasDeLeads()).toHaveLength(0);
  });

  it("grava a empresa com NIF válido e a leitura devolve os mesmos dados (ida e volta)", async () => {
    const criado = await createLeadHandler(banco as never, ctxPt, novoPt(faturamentoValido));
    expect(leadGravado().valores).toMatchObject({
      billing_to: "company",
      billing_company_name: "Oficina Aurora, Lda.",
      billing_tax_id: NIF_VALIDO,
      billing_address: "Rua do Comércio 12, 1100-123 Lisboa",
      billing_address_same_as_delivery: false,
    });
    const id = (criado as { id: string }).id;
    const lido = await getLeadHandler(banco as never, ctxPt, id);
    expect(lido).toMatchObject({
      billing_to: "company",
      billing_company_name: "Oficina Aurora, Lda.",
      billing_tax_id: NIF_VALIDO,
      billing_address: "Rua do Comércio 12, 1100-123 Lisboa",
      billing_address_same_as_delivery: false,
    });
  });

  it("PATCH: recusa NIF inválido sobre o negócio existente e não grava", async () => {
    await expect(
      updateLeadHandler(banco as never, ctxPt, LEAD_PT, {
        ...faturamentoValido,
        billing_tax_id: NIF_INVALIDO,
      } as never),
    ).rejects.toMatchObject({
      status: 422,
      code: "validation_failed",
      message: "NIPC inválido",
    });
    expect(escritasDeLeads()).toHaveLength(0);
  });

  it("PATCH: grava a faturação à empresa e a leitura devolve os dados (ida e volta)", async () => {
    await updateLeadHandler(banco as never, ctxPt, LEAD_PT, faturamentoValido as never);
    expect(leadGravado().valores).toMatchObject(faturamentoValido);
    const lido = await getLeadHandler(banco as never, ctxPt, LEAD_PT);
    expect(lido).toMatchObject(faturamentoValido);
  });

  it("PATCH parcial sobre empresa já gravada valida o ESTADO resultante", async () => {
    await updateLeadHandler(banco as never, ctxPt, LEAD_PT, faturamentoValido as never);
    // Trocar só a morada não precisa reenviar firma/NIF: o estado anterior conta.
    await expect(
      updateLeadHandler(banco as never, ctxPt, LEAD_PT, {
        billing_address: "Avenida da Liberdade 5, 1250-096 Lisboa",
      } as never),
    ).resolves.toBeTruthy();
    const lido = await getLeadHandler(banco as never, ctxPt, LEAD_PT);
    expect(lido).toMatchObject({
      billing_to: "company",
      billing_tax_id: NIF_VALIDO,
      billing_address: "Avenida da Liberdade 5, 1250-096 Lisboa",
    });
    // E um PATCH de título não zera a faturação gravada.
    await updateLeadHandler(banco as never, ctxPt, LEAD_PT, { title: "Só o título" } as never);
    const lido2 = await getLeadHandler(banco as never, ctxPt, LEAD_PT);
    expect(lido2).toMatchObject({
      title: "Só o título",
      billing_to: "company",
      billing_company_name: "Oficina Aurora, Lda.",
      billing_tax_id: NIF_VALIDO,
    });
  });

  it("morada separada sem morada fiscal é recusada com 422", async () => {
    await expect(
      updateLeadHandler(banco as never, ctxPt, LEAD_PT, {
        ...faturamentoValido,
        billing_address: null,
      } as never),
    ).rejects.toMatchObject({
      status: 422,
      code: "validation_failed",
      message: "Informe o endereço fiscal da empresa.",
    });
    expect(escritasDeLeads()).toHaveLength(0);
  });
});

describe("handler — empresa no Brasil (país BR): o comportamento de hoje", () => {
  it("aceita documento fora da régua de PT e grava/le de volta", async () => {
    const payload = {
      billing_to: "company" as const,
      billing_company_name: "Aurora Serviços Ltda.",
      billing_tax_id: "00.000.000/0000-00",
      billing_address: "Av. Paulista 1000, São Paulo",
      billing_address_same_as_delivery: false,
    };
    await expect(
      updateLeadHandler(banco as never, ctxBr, LEAD_BR, payload as never),
    ).resolves.toBeTruthy();
    const lido = await getLeadHandler(banco as never, ctxBr, LEAD_BR);
    expect(lido).toMatchObject(payload);
  });
});

describe("portão do módulo faturacao_do_negocio na API (desligado, o padrão da instalação)", () => {
  it("com o módulo desligado, corpo com billing_* é recusado sem gravar no POST e no PATCH", async () => {
    tabelas.platform_config = [];

    await expect(
      createLeadHandler(banco as never, ctxPt, novoPt(faturamentoValido)),
    ).rejects.toMatchObject({
      status: 422,
      code: "module_disabled",
      message: "O módulo de faturamento do negócio está desligado.",
    });
    expect(escritasDeLeads()).toHaveLength(0);

    await expect(
      updateLeadHandler(banco as never, ctxPt, LEAD_PT, { billing_to: "company" } as never),
    ).rejects.toMatchObject({
      status: 422,
      code: "module_disabled",
      message: "O módulo de faturamento do negócio está desligado.",
    });
    expect(escritasDeLeads()).toHaveLength(0);
  });

  it("controle: sem billing_*, o PATCH comum passa com o módulo desligado", async () => {
    tabelas.platform_config = [];
    await expect(
      updateLeadHandler(banco as never, ctxPt, LEAD_PT, { title: "Só o título" } as never),
    ).resolves.toBeTruthy();
  });
});

describe("vocabulário da faturação: chaves pt-BR, formas de Portugal no catálogo pt-PT", () => {
  it("o pt-BR mostra a própria chave e o pt-PT traz as formas de Portugal", () => {
    expect(traduzir("Razão social", "pt-BR")).toBe("Razão social");
    expect(traduzir("Endereço fiscal", "pt-BR")).toBe("Endereço fiscal");
    expect(traduzir("Endereço de cobrança igual ao de entrega", "pt-BR")).toBe(
      "Endereço de cobrança igual ao de entrega",
    );
    expect(traduzir("Razão social", "pt-PT")).toBe("Firma");
    expect(traduzir("Endereço fiscal", "pt-PT")).toBe("Morada fiscal");
    expect(traduzir("Endereço de cobrança igual ao de entrega", "pt-PT")).toBe(
      "Morada de faturação igual à de entrega",
    );
    expect(traduzir("CNPJ", "pt-PT")).toBe("NIF/NIPC");
  });
});

// Levar para outro funil cria um negócio novo e encerra o antigo (P-01). Sem a
// faturação no clone, o card aberto dizia «o próprio contato» e a fatura sairia
// para a pessoa.
describe("levar para outro funil — a faturação acompanha o negócio", () => {
  const etapa = {
    id: ETAPA_PT,
    pipeline_id: PIPELINE_PT,
    position: 1000,
    is_won: false,
    is_lost: false,
    is_archived: false,
  };
  const origem = (extra: Partial<OrigemParaClonar> = {}): OrigemParaClonar => ({
    id: "77777777-7777-4777-8777-777777777777",
    pipeline_id: "88888888-8888-4888-8888-888888888888",
    status: "open",
    title: "Negócio da empresa",
    ...extra,
  });
  const clona = (extra?: Partial<OrigemParaClonar>) =>
    createLeadHandler(banco as never, ctxPt, montaPayloadDoClone(origem(extra), etapa));

  it("com o módulo ligado, o card novo leva os cinco campos", async () => {
    await clona(faturamentoValido);
    expect(leadGravado().valores).toMatchObject(faturamentoValido);
  });

  it("com o módulo desligado, a troca funciona e o dado guardado não se perde", async () => {
    tabelas.platform_config = [];
    await clona(faturamentoValido);
    expect(leadGravado().valores).toMatchObject(faturamentoValido);
  });

  it("com o módulo desligado e sem faturação, o card novo nasce como o próprio contato", async () => {
    tabelas.platform_config = [];
    await clona();
    expect(leadGravado().valores).toMatchObject({
      billing_to: null,
      billing_company_name: null,
      billing_tax_id: null,
      billing_address: null,
      billing_address_same_as_delivery: true,
    });
  });

  it("o número antigo que a régua do país recusaria não barra a troca de funil", async () => {
    await clona({ ...faturamentoValido, billing_tax_id: NIF_INVALIDO });
    expect(leadGravado().valores).toMatchObject({ billing_tax_id: NIF_INVALIDO });
  });

  it("a automação lê da origem as cinco colunas que o clone copia", () => {
    const lidas = COLUNAS_DA_ORIGEM.split(",").map((coluna) => coluna.trim());
    expect(lidas).toEqual(expect.arrayContaining([...CAMPOS_DE_FATURACAO]));
  });

  it("o corpo da requisição não alcança o caminho herdado", () => {
    const r = createLeadSchema.safeParse({
      pipeline_id: PIPELINE_PT,
      stage_id: ETAPA_PT,
      title: "Negócio",
      faturacao_da_origem: faturamentoValido,
    });
    expect(r.success && "faturacao_da_origem" in r.data).toBe(false);
  });
});
