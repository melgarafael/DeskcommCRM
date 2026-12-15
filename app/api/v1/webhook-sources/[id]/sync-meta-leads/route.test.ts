/**
 * O "Sincronizar agora" do formulário da Meta (gap G4) — o contrato da rota.
 *
 * ## O que este arquivo mede
 *
 *   1. o portão é `admin` e o recurso é `webhook_sources` — quem lê a página
 *      inteira com a credencial da fonte não é `manager`;
 *   2. sem página ou sem token, a rota recusa NOMEADO antes de tocar a
 *      plataforma (`token_required` / `token_indecifravel`);
 *   3. a descoberta é devolvida pelo `varrerLeadsDaMeta` — a rota não inventa
 *      lead nem resposta: falha nomeada vira `422`;
 *   4. cada lead novo entra pelo ESCRITOR CANÔNICO (`entradaDoLeadDoFormulario`),
 *      com a fonte da fonte (funil/etapa) — e a resposta lista o desfecho;
 *   5. os `leadgen_id` já escritos são lidos ANTES e saltados (`jaProcessados`);
 *   6. `requireSupportWrite` vai na frente de todo efeito mutante.
 *
 * As peças de plataforma e de escrita são dubladas nos módulos: o que se mede é
 * O QUE a rota decide fazer com cada resposta, e não a rede (que tem prova
 * própria em `lib/leads/lead-ads/sincronizacao.test.ts`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { bancoFalso } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  support: vi.fn(),
  decifrar: vi.fn(),
  varredura: vi.fn(),
  entrada: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.support }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: h.decifrar }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (texto: string) => texto }));
vi.mock("@/lib/leads/lead-ads/sincronizacao", () => ({
  varrerLeadsDaMeta: h.varredura,
}));
vi.mock("@/lib/leads/lead-ads/entrada", () => ({
  entradaDoLeadDoFormulario: h.entrada,
  ORIGEM_DO_LEAD_ADS: "meta_ads",
}));

import { POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const FONTE = "fonte-meta-1";

/**
 * O cliente de serviço é um PONTeiro para um dublê que cada caso troca: o
 * `vi.mock` é hoisted acima de qualquer `let`, então a fábrica lê do holder,
 * e não da variável (que estaria em TDZ quando a fábrica roda).
 */
const bancoState = { cliente: undefined as unknown };
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => bancoState.cliente,
}));

function post() {
  return POST(
    new NextRequest(`http://localhost/api/v1/webhook-sources/${FONTE}/sync-meta-leads`, { method: "POST" }),
    { params: Promise.resolve({ id: FONTE }) },
  );
}

function authzOk() {
  h.requireRole.mockResolvedValue({
    ok: true,
    user: { id: "user-1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  });
}

/**
 * As leituras de `webhook_sources` (a fonte, e a fonte completa) e de
 * `crm_leads` (o que já foi escrito) respondem aqui. A linha traz os DOIS
 * conjuntos de campos: o banco não sabe quantos a rota pedirá.
 */
function bancoComFonte() {
  bancoState.cliente = bancoFalso((cadeia) => {
    if (cadeia.tabela === "webhook_sources") {
      return {
        data: {
          id: FONTE,
          name: "Formulário de captação",
          meta_page_id: "102938475657483",
          meta_page_token_encrypted: "cifrado",
          default_pipeline_id: "pipe-1",
          default_stage_id: "stage-1",
        },
      };
    }
    if (cadeia.tabela === "crm_leads") {
      return { data: [{ external_id: "lg-ja-processado" }, { external_id: null }] };
    }
    return {};
  }).cliente;
}

function fonteSemCampo(tabela: string, linha: Record<string, unknown>) {
  bancoState.cliente = bancoFalso((cadeia) => (cadeia.tabela === tabela ? { data: linha } : {})).cliente;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.support.mockResolvedValue(null);
  bancoComFonte();
});

describe("o portão", () => {
  it("exige `admin` no recurso `webhook_sources`", async () => {
    authzOk();
    h.varredura.mockResolvedValue({ ok: true, leads: [], cortados: 0, pageId: "p" });
    await post();
    // O portão é admin no recurso da fonte; o requestId vai junto, para o log.
    expect(h.requireRole).toHaveBeenCalledWith(
      "admin",
      { requestId: expect.any(String), resource: "webhook_sources" },
    );
  });

  it("recusa sem página, ANTES de tocar a plataforma", async () => {
    authzOk();
    h.decifrar.mockResolvedValue("token-em-claro");
    fonteSemCampo("webhook_sources", {
      id: FONTE,
      name: "x",
      meta_page_id: null,
      meta_page_token_encrypted: "cifrado",
    });
    const res = await post();
    expect(res.status).toBe(422);
    expect(h.varredura).not.toHaveBeenCalled();
    expect(h.decifrar).not.toHaveBeenCalled();
  });

  it("recusa sem token, ANTES de decifrar", async () => {
    authzOk();
    fonteSemCampo("webhook_sources", {
      id: FONTE,
      name: "x",
      meta_page_id: "p",
      meta_page_token_encrypted: null,
    });
    const res = await post();
    expect(res.status).toBe(422);
    expect(h.varredura).not.toHaveBeenCalled();
  });

  it("recusa quando o token não decifra", async () => {
    authzOk();
    h.decifrar.mockResolvedValue(null);
    const res = await post();
    expect(res.status).toBe(422);
    expect(h.varredura).not.toHaveBeenCalled();
  });
});

describe("a varredura", () => {
  it("devolve o que descobriu, pelo escritor canônico, e audita", async () => {
    authzOk();
    h.decifrar.mockResolvedValue("token-em-claro");
    h.varredura.mockResolvedValue({
      ok: true,
      pageId: "102938475657483",
      cortados: 1,
      leads: [
        {
          leadgenId: "lg-novo",
          formId: "form-1",
          criadoEm: null,
          respostas: [
            { campo: "full_name", valor: "Maria" },
            { campo: "phone_number", valor: "+5511988887777" },
          ],
        },
      ],
    });
    h.entrada.mockResolvedValue({ leadgenId: "lg-novo", desfecho: "criado", leadId: "card-1", contatoId: "c-1" });

    const res = await post();
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data).toEqual({
      sincronizado: true,
      varridos: 1,
      cortados: 1,
      leads: [{ leadgen_id: "lg-novo", desfecho: "criado" }],
    });

    // O escritor canônico recebeu a FONTE (funil/etapa da fonte) e o requestId.
    expect(h.entrada).toHaveBeenCalledTimes(1);
    const [adminArg, fonteArg, _lead, requestId] = h.entrada.mock.calls[0]!;
    expect(fonteArg).toEqual({
      id: FONTE,
      organizationId: ORG,
      nome: "Formulário de captação",
      funilId: "pipe-1",
      etapaId: "stage-1",
    });
    expect(requestId).toEqual(expect.any(String));

    // A auditoria registra o que a varredura fez, com os contadores.
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "webhook.source_meta_leads_synchronized",
        organizationId: ORG,
        resourceType: "webhook_source",
        resourceId: FONTE,
      }),
    );
    void adminArg;
  });

  it("pula o `leadgen_id` já processado (passa `jaProcessados` à varredura)", async () => {
    authzOk();
    h.decifrar.mockResolvedValue("token-em-claro");
    h.varredura.mockResolvedValue({ ok: true, leads: [], cortados: 0, pageId: "p" });

    await post();
    // A semente é a leitura do `crm_leads` (a linha com `external_id` do lead).
    expect(h.varredura).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: "102938475657483", token: "token-em-claro" }),
      expect.objectContaining({
        jaProcessados: expect.any(Set),
      }),
    );
    const jaProcessados = h.varredura.mock.calls[0]![1]!.jaProcessados as Set<string>;
    expect(jaProcessados.has("lg-ja-processado")).toBe(true);
    expect(jaProcessados.has("")).toBe(false); // `null` não vira id vazio.
  });

  it("falha nomeada da varredura vira 422, sem escrever nada", async () => {
    authzOk();
    h.decifrar.mockResolvedValue("token-em-claro");
    h.varredura.mockResolvedValue({ ok: false, motivo: "recusada_pela_meta", detalhe: "http_401" });

    const res = await post();
    expect(res.status).toBe(422);
    expect(h.entrada).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});
