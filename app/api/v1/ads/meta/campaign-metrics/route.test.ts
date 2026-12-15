/**
 * O contrato da rota de campanha-métricas (gap G6).
 *
 *   1. o portão é `manager` no recurso `ads_insights`, mesmo de `campaigns`;
 *   2. sem leitura conectada, a falha é a frase comum do eixo (422/503,
 *      nunca 401) — o token que caiu é da plataforma, não da sessão;
 *   3. a soma do gasto vem de `meta_campaign_metrics` paginada, e a do
 *      funil, de `crm_leads` com a fonte do formulário e a janela pedida;
 *   4. a resposta carrega as contagens de truncamento — número cortado por
 *      página não pode virar "o número" na tela.
 *
 * O cruzamento em si (`CPL/CPQL/CPA/ROAS`) tem prova própria em
 * `lib/plataformas-de-anuncio/meta/gasto-de-campanha.test.ts`; aqui se mede
 * o que a ROTA decide fazer com cada leitura.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { bancoFalso } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  authDual: vi.fn(),
  teto: vi.fn(),
  credencial: vi.fn(),
  pagina: vi.fn(),
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: h.authDual,
  tetoDeEscritaDoToken: h.teto,
}));
vi.mock("@/lib/plataformas-de-anuncio/credenciais-de-leitura", () => ({
  lerCredencialDeLeitura: h.credencial,
}));

const bancoState = { cliente: undefined as unknown };
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => bancoState.cliente,
}));

vi.mock("@/lib/supabase/pagina", () => ({
  lerPaginado: h.pagina,
}));

import { GET } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/v1/ads/meta/campaign-metrics?from=2026-12-01&to=2026-12-07", {
    method: "GET",
  });
}

function authOk() {
  h.authDual.mockResolvedValue({
    ok: true,
    organizationId: ORG,
    actor: { type: "user", id: "u-1" },
    via: "session",
  });
  h.teto.mockResolvedValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  authOk();
  h.credencial.mockResolvedValue({ ok: true, credencial: { accessToken: "t", contaPadrao: "act_1" } });
});

describe("o portão e a ausência de conexão", () => {
  it("exige `manager` no recurso `ads_insights`, como a rota de campanhas", async () => {
    h.pagina.mockResolvedValue({ linhas: [], truncado: false, erro: null });
    await GET(req());
    expect(h.authDual).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ resource: "ads_insights", role: "manager", scope: "mcp:read" }),
    );
    expect(h.teto).toHaveBeenCalledWith(expect.anything(), "ads_insights", expect.any(String));
  });

  it("sem conexão, a falha é a do eixo — 422, nunca 401", async () => {
    h.credencial.mockResolvedValue({ ok: false, motivo: "sem_conexao" });
    const res = await GET(req());
    const corpo = await res.json();
    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("ads_sem_conexao");
    expect(h.pagina).not.toHaveBeenCalled();
  });

  it("chave mestra ausente é falha de instalação — 503", async () => {
    h.credencial.mockResolvedValue({ ok: false, motivo: "cifra_indisponivel" });
    const res = await GET(req());
    expect(res.status).toBe(503);
  });
});

describe("a leitura do período", () => {
  it("some o gasto por campanha e cruza com o funil na janela pedida", async () => {
    const paginacoes: string[] = [];
    h.pagina.mockImplementation(async (pagina: (a: number, b: number, c: boolean) => Promise<unknown>) => {
      const r = (await pagina(0, 999, true)) as { data?: unknown[] };
      paginacoes.push(String(r.data?.length ?? 0));
      return {
        linhas: (r.data ?? []) as never,
        truncado: false,
        erro: null,
      };
    });

    bancoState.cliente = bancoFalso((cadeia) => {
      if (cadeia.tabela === "meta_campaign_metrics") {
        return { data: [{ account_id: "act_1", campaign_id: "cmp-1", spend_cents: 5_000, currency: "USD", campaign_name: "A" }] };
      }
      if (cadeia.tabela === "crm_leads") {
        return {
          data: [
            {
              source: "meta_ads",
              source_metadata: { meta_lead_ads: { campaign_id: "cmp-1" } },
              custom_fields: { classificacao_inicial_status: "classificado" },
              status: "won",
              value_cents: 20_000,
              currency: "USD",
            },
          ],
        };
      }
      return {};
    }).cliente;

    const res = await GET(req());
    const corpo = await res.json();
    expect(res.status).toBe(200);
    expect(corpo.data.campanhas).toHaveLength(1);
    expect(corpo.data.campanhas[0]).toMatchObject({
      campanhaId: "cmp-1",
      gastoCents: 5_000,
      leads: 1,
      leadsQualificados: 1,
      ganhos: 1,
      receitaCents: 20_000,
      roas: 4,
    });
    expect(corpo.data.periodo).toEqual({ from: "2026-12-01", to: "2026-12-07" });
    expect(corpo.data.gasto_truncado).toBeNull();
    expect(corpo.data.funil_truncado).toBeNull();
    void paginacoes;
  });

  it("negócio de OUTRA fonte não entra no cruzamento", async () => {
    // A página do funil devolve um card do WhatsApp: mesmo período, mas
    // `source` diferente. `negocioDaLinha` o descarta — o gasto continua
    // medido, mas nenhum lead é imputado à campanha.
    h.pagina.mockImplementation(async (pagina: (a: number, b: number, c: boolean) => Promise<unknown>) => {
      const r = (await pagina(0, 999, true)) as { data?: unknown[] };
      return { linhas: (r.data ?? []) as never, truncado: false, erro: null };
    });
    bancoState.cliente = bancoFalso((cadeia) => {
      if (cadeia.tabela === "meta_campaign_metrics") {
        return { data: [{ account_id: "act_1", campaign_id: "cmp-1", spend_cents: 1_000, currency: "USD" }] };
      }
      if (cadeia.tabela === "crm_leads") {
        return {
          data: [
            {
              source: "whatsapp",
              source_metadata: { meta_lead_ads: { campaign_id: "cmp-1" } },
              custom_fields: {},
              status: "won",
              value_cents: 50_000,
              currency: "USD",
            },
          ],
        };
      }
      return {};
    }).cliente;

    const res = await GET(req());
    const corpo = await res.json();
    expect(corpo.data.campanhas[0].leads).toBe(0);
    expect(corpo.data.campanhas[0].ganhos).toBe(0);
    expect(corpo.data.campanhas[0].cplCents).toBeNull();
    // O gasto ainda é medido mesmo sem lead imputado.
    expect(corpo.data.campanhas[0].gastoCents).toBe(1_000);
  });

  it("a leitura cortada em página avisa, não finge o número", async () => {
    h.pagina.mockResolvedValue({ linhas: [], truncado: true, erro: null });
    bancoState.cliente = bancoFalso(() => ({ data: [] })).cliente;

    const res = await GET(req());
    const corpo = await res.json();
    expect(corpo.data.funil_truncado).toBe(true);
    expect(corpo.data.gasto_truncado).toBe(true);
  });
});
