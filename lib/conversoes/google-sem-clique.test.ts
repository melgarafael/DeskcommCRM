/**
 * Issue #6272 — origem Google sem identificador de clique.
 *
 * O navegador apaga `gclid`/`gbraid`/`wbraid` e mantém os demais parâmetros do
 * sufixo da campanha (`utm_*`, `google_adgroup_id`...). O lead continua sendo
 * do Google Ads: a venda sai só com o telefone em hash e o negócio entra em
 * Análise › Google Ads. Sem sinal explícito do Google, nada muda.
 */
import { describe, expect, it, vi } from "vitest";
import { lerAtribuicaoDaVenda } from "@/lib/conversoes/leitura-da-atribuicao";
import { lerPainelGoogle } from "@/lib/plataformas-de-anuncio/google/ler-painel";
import { montarEvento } from "@/lib/plataformas-de-anuncio/google/data-manager";
import { telefoneCriptografado } from "@/lib/plataformas-de-anuncio/google/telefone";
import type { ConversaoOffline, CredencialDeConversao } from "@/lib/plataformas-de-anuncio/types";

const ORG = "org-1";
const CONTATO = "contato-1";
const TELEFONE = "5511999998888";

function adminComContato(
  source_metadata: Record<string, unknown>,
  restricao: Record<string, unknown> = {},
) {
  const contato = {
    phone_number: TELEFONE,
    name: "Ana",
    email: null,
    birthdate: null,
    zip_code: null,
    city: null,
    state: null,
    is_anonymized: false,
    is_blocked: false,
    is_personal: false,
    consent: null,
    source_metadata,
    ...restricao,
  };
  const admin = {
    from(tabela: string) {
      if (tabela !== "contacts") throw new Error(`tabela inesperada: ${tabela}`);
      return {
        select() {
          return {
            eq() {
              return {
                eq() {
                  return { maybeSingle: async () => ({ data: contato, error: null }) };
                },
              };
            },
          };
        },
      };
    },
  };
  return admin as never;
}

function credencialGoogle(enviarTelefone: boolean): CredencialDeConversao {
  return {
    datasetId: "1234567890",
    accessToken: "",
    testEventCode: null,
    google: {
      api: "data_manager",
      refreshToken: "r",
      customerId: "1234567890",
      loginCustomerId: null,
      conversionActionId: "99",
      enviarTelefone,
    },
  };
}

describe("venda Google sem clique", () => {
  const utmsDoGoogle = {
    utm_source: "google",
    utm_medium: "cpc",
    utm_campaign: "implante-df",
    utm_term: "implante",
    google_campaign_id: "90071992547409930001",
    google_adgroup_id: "456",
    google_ad_id: "789",
    google_customer_id: "1234567890",
  };

  it.each([
    {
      caso: "lead da página (ad_platform site + ad_click_source site)",
      metadata: {
        ad_platform: "site",
        ad_source_id: null,
        ad_click_source: "site",
        origem: "site",
        ...utmsDoGoogle,
      },
    },
    {
      caso: "lead do webhook sem ad_platform",
      metadata: { origem: "anuncio", ...utmsDoGoogle },
    },
  ])("$caso: atribui ao Google e envia só o telefone em hash", async ({ metadata }) => {
    const leitura = await lerAtribuicaoDaVenda(
      adminComContato(metadata),
      ORG,
      CONTATO,
      { source_metadata: metadata },
    );
    expect(leitura.temAtribuicao).toBe(true);
    if (!leitura.temAtribuicao) return;
    expect(leitura.atribuicao).toMatchObject({
      plataforma: "google_ads",
      cliqueDeOrigem: "",
      telefone: TELEFONE,
      contaGoogleDoClique: "1234567890",
    });
    expect(leitura.atribuicao.identificadoresGoogle).toBeUndefined();

    const conversao: ConversaoOffline = {
      organizationId: ORG,
      leadId: "lead-1",
      evento: "Purchase",
      eventoId: "lead-1:Purchase",
      ocorridoEm: new Date("2026-12-15T12:00:00.000Z"),
      cliqueDeOrigem: leitura.atribuicao.cliqueDeOrigem,
      identificadoresGoogle: leitura.atribuicao.identificadoresGoogle,
      telefone: leitura.atribuicao.telefone,
      valorCentavos: 50_000,
      moeda: "BRL",
    };
    const evento = montarEvento(credencialGoogle(true), conversao) as {
      encoding?: string;
      events: Array<Record<string, unknown>>;
    };
    expect(evento.encoding).toBe("HEX");
    expect(evento.events[0]).not.toHaveProperty("adIdentifiers");
    expect(evento.events[0]).toMatchObject({
      transactionId: "lead-1:Purchase",
      userData: {
        userIdentifiers: [{ phoneNumber: telefoneCriptografado(TELEFONE) }],
      },
    });
  });

  it("sem sinal explícito do Google continua sem atribuição", async () => {
    for (const metadata of [
      { ad_platform: "site", ad_source_id: null, origem: "site", utm_source: "google" },
      { ad_platform: "google_ads", google_customer_id: "1234567890" },
      { ad_platform: "site", ad_source_id: null, utm_campaign: "pesquisa" },
    ]) {
      const leitura = await lerAtribuicaoDaVenda(
        adminComContato(metadata),
        ORG,
        CONTATO,
        { source_metadata: metadata },
      );
      expect(leitura).toEqual({ temAtribuicao: false, motivo: "sem_atribuicao" });
    }
  });

  // O envio sem clique é NOVO: contato restringido fica como na main, sem
  // atribuição e sem motivo novo — o telefone dele não sai por este caminho.
  it.each([
    {
      caso: "recusou marketing",
      restricao: { consent: { marketing: { declined_at: "2026-12-01T00:00:00.000Z" } } },
    },
    { caso: "bloqueado", restricao: { is_blocked: true } },
  ])("contato que $caso continua sem atribuição", async ({ restricao }) => {
    const metadata = {
      ad_platform: "site",
      ad_source_id: null,
      ad_click_source: "site",
      origem: "site",
      ...utmsDoGoogle,
    };
    const leitura = await lerAtribuicaoDaVenda(
      adminComContato(metadata, restricao),
      ORG,
      CONTATO,
      { source_metadata: metadata },
    );
    expect(leitura).toEqual({ temAtribuicao: false, motivo: "sem_atribuicao" });
  });

  it("origem deduzida pelo horário continua fora mesmo com parâmetros do Google", async () => {
    const metadata = {
      ad_platform: "site",
      ad_source_id: null,
      origem_inferida_por: "horario",
      ...utmsDoGoogle,
    };
    const leitura = await lerAtribuicaoDaVenda(
      adminComContato(metadata),
      ORG,
      CONTATO,
      { source_metadata: metadata },
    );
    expect(leitura).toEqual({ temAtribuicao: false, motivo: "sem_atribuicao" });
  });
});

describe("Análise › Google Ads conta o negócio sem clique", () => {
  const negocioSemClique = {
    id: "g1",
    organization_id: ORG,
    created_at: "2026-04-02T01:10:00Z",
    source: "webhook",
    status: "won",
    value_cents: 50_000,
    currency: "BRL" as string | null,
    google_customer_id: "1234567890",
    google_campaign_id: "90071992547409930001",
    utm_campaign: "implante-df",
    utm_term: "implante",
    google_adgroup_id: "456",
  };

  it("expande a consulta para quem tem os parâmetros do Google e devolve a linha", async () => {
    const or = vi.fn();
    const select = vi.fn(() => {
      let pagina = [negocioSemClique];
      const query = {
        eq(campo: "organization_id", valor: string) {
          pagina = pagina.filter((n) => (n as Record<string, unknown>)[campo] === valor);
          return query;
        },
        or(expressao: string) {
          or(expressao);
          return query;
        },
        gte(campo: "created_at", valor: string) {
          pagina = pagina.filter((n) => n[campo] >= valor);
          return query;
        },
        lt(campo: "created_at", valor: string) {
          pagina = pagina.filter((n) => n[campo] < valor);
          return query;
        },
        gt(campo: "id", valor: string) {
          pagina = pagina.filter((n) => n[campo] > valor);
          return query;
        },
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        then(resolve: (r: unknown) => void) {
          resolve({ data: pagina.slice(0, 2), error: null });
        },
      };
      return query;
    });
    const db = { from: () => ({ select }) } as never;

    const linhas = await lerPainelGoogle(
      db,
      ORG,
      "2026-04-01",
      "2026-04-04",
      "America/Sao_Paulo",
      "BRL",
    );

    expect(linhas).toMatchObject([
      {
        conta: "1234567890",
        campanha: "implante-df",
        campanhaId: "90071992547409930001",
        grupoId: "456",
        negocios: 1,
        ganhos: 1,
        valorGanhoCentavos: 50_000,
      },
    ]);
    const expressao = String(or.mock.calls[0]?.[0] ?? "");
    expect(expressao).toContain("source_metadata->>ad_platform.eq.google_ads");
    expect(expressao).toContain("source_metadata->>google_campaign_id.not.is.null");
    expect(expressao).toContain("source_metadata->>google_adgroup_id.not.is.null");
    expect(expressao).toContain("source_metadata->>utm_source.ilike.google");
    expect(expressao).toContain("source_metadata->>utm_medium.ilike.cpc");
    expect(expressao).toContain("source_metadata->>origem_inferida_por.is.null");
  });
});
