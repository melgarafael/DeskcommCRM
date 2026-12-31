/**
 * A conta da conversão por anúncio e campanha (#6316): a partir dos contatos da
 * coorte e dos negócios do período, cada anúncio/campanha mostra contatos,
 * propostas, vendas, valor fechado e taxa — e anúncio sem venda aparece com
 * zero em vez de sumir.
 */
import { describe, expect, it } from "vitest";

import {
  montarConversaoPorAnuncio,
  type ContatoDaCoorte,
  type NegocioDaCoorte,
} from "./conversao-por-anuncio";

const JANELA = { from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" };

function contato(
  id: string,
  metadata: Record<string, unknown> | null = null,
  extra: Partial<ContatoDaCoorte> = {},
): ContatoDaCoorte {
  return {
    id,
    created_at: "2026-09-10T12:00:00.000Z",
    source_metadata: metadata,
    source: "whatsapp",
    ...extra,
  };
}

function anuncio(ad_id: string, titulo: string, extra: Record<string, unknown> = {}) {
  return {
    ad_platform: "meta_ads",
    ad_id,
    ad_title: titulo,
    ad_captured_at: "2026-09-10T11:59:00.000Z",
    ...extra,
  };
}

function negocio(parcial: Partial<NegocioDaCoorte>): NegocioDaCoorte {
  return {
    id: "negocio-1",
    contact_id: "contato-1",
    status: "open",
    value_cents: null,
    currency: "BRL",
    created_at: "2026-09-12T12:00:00.000Z",
    closed_at: null,
    ...parcial,
  };
}

describe("montarConversaoPorAnuncio", () => {
  it("agrupa por anúncio e por campanha, contando propostas, vendas, valor fechado e taxa", () => {
    const r = montarConversaoPorAnuncio({
      contatos: [
        contato("contato-1", anuncio("120210000000000001", "Promo de verão", { utm_campaign: "Campanha A" })),
        contato("contato-2", anuncio("120210000000000001", "Promo de verão", { utm_campaign: "Campanha A" })),
      ],
      negocios: [
        negocio({
          id: "negocio-1",
          contact_id: "contato-1",
          status: "won",
          value_cents: 5000,
          created_at: "2026-09-05T12:00:00.000Z",
          closed_at: "2026-09-15T12:00:00.000Z",
        }),
        negocio({
          id: "negocio-2",
          contact_id: "contato-2",
          status: "open",
          created_at: "2026-09-06T12:00:00.000Z",
        }),
      ],
      janela: JANELA,
      moedaDaOrganizacao: "BRL",
    });

    expect(r.moeda).toBe("BRL");
    expect(r.total).toEqual({
      contatos: 2,
      propostas: 2,
      vendas: 1,
      valor_fechado_centavos: 5000,
      taxa_conversao: 0.5,
    });
    expect(r.por_anuncio).toEqual([
      {
        ad_id: "120210000000000001",
        titulo: "Promo de verão",
        contatos: 2,
        propostas: 2,
        vendas: 1,
        valor_fechado_centavos: 5000,
        taxa_conversao: 0.5,
      },
    ]);
    expect(r.por_campanha).toEqual([
      {
        campanha: "Campanha A",
        contatos: 2,
        propostas: 2,
        vendas: 1,
        valor_fechado_centavos: 5000,
        taxa_conversao: 0.5,
      },
    ]);
    expect(r.sem_anuncio).toMatchObject({ contatos: 0, propostas: 0, vendas: 0, taxa_conversao: null });
    expect(r.sem_campanha).toMatchObject({ contatos: 0, propostas: 0, vendas: 0, taxa_conversao: null });
  });

  it("anúncio sem venda aparece com zeros e taxa 0, nunca some da lista", () => {
    const r = montarConversaoPorAnuncio({
      contatos: [
        contato("contato-1", anuncio("120210000000000001", "Sem venda")),
        contato("contato-2", anuncio("120210000000000002", "Com venda")),
      ],
      negocios: [
        negocio({
          id: "negocio-1",
          contact_id: "contato-2",
          status: "won",
          value_cents: 1000,
          closed_at: "2026-09-15T12:00:00.000Z",
        }),
      ],
      janela: JANELA,
      moedaDaOrganizacao: "BRL",
    });

    expect(r.por_anuncio).toEqual([
      {
        ad_id: "120210000000000002",
        titulo: "Com venda",
        contatos: 1,
        propostas: 1,
        vendas: 1,
        valor_fechado_centavos: 1000,
        taxa_conversao: 1,
      },
      {
        ad_id: "120210000000000001",
        titulo: "Sem venda",
        contatos: 1,
        propostas: 0,
        vendas: 0,
        valor_fechado_centavos: 0,
        taxa_conversao: 0,
      },
    ]);
  });

  it("linha `sem anúncio` e linha `sem campanha` entram nos totais, e campanha de site sem anúncio aparece", () => {
    const r = montarConversaoPorAnuncio({
      contatos: [
        contato("contato-1", { utm_campaign: "Site" }),
        contato("contato-2", anuncio("120210000000000001", "Promo", { utm_campaign: "Site" })),
        contato("contato-3", { ad_platform: "meta_ads", ad_id: "120210000000000002", ad_title: "Sem campanha" }),
      ],
      negocios: [],
      janela: JANELA,
      moedaDaOrganizacao: "BRL",
    });

    expect(r.total.contatos).toBe(3);
    expect(r.sem_anuncio).toMatchObject({ contatos: 1, ad_id: null, titulo: null });
    expect(r.por_anuncio).toHaveLength(2);
    expect(r.sem_anuncio.contatos + r.por_anuncio.reduce((s, l) => s + l.contatos, 0)).toBe(
      r.total.contatos,
    );

    expect(r.por_campanha).toEqual([
      {
        campanha: "Site",
        contatos: 2,
        propostas: 0,
        vendas: 0,
        valor_fechado_centavos: 0,
        taxa_conversao: 0,
      },
    ]);
    expect(r.sem_campanha).toMatchObject({ contatos: 1, campanha: null });
    expect(r.sem_campanha.contatos + r.por_campanha.reduce((s, l) => s + l.contatos, 0)).toBe(
      r.total.contatos,
    );
  });

  it("dois negócios do mesmo contato contam uma proposta e uma venda, mas somam o valor dos dois ganhos", () => {
    const r = montarConversaoPorAnuncio({
      contatos: [contato("contato-1", anuncio("120210000000000001", "Promo"))],
      negocios: [
        negocio({
          id: "negocio-1",
          contact_id: "contato-1",
          status: "won",
          value_cents: 1000,
          created_at: "2026-09-02T12:00:00.000Z",
          closed_at: "2026-09-05T12:00:00.000Z",
        }),
        negocio({
          id: "negocio-2",
          contact_id: "contato-1",
          status: "won",
          value_cents: 2500,
          created_at: "2026-09-03T12:00:00.000Z",
          closed_at: "2026-09-06T12:00:00.000Z",
        }),
      ],
      janela: JANELA,
      moedaDaOrganizacao: "BRL",
    });

    expect(r.por_anuncio[0]).toMatchObject({
      contatos: 1,
      propostas: 1,
      vendas: 1,
      valor_fechado_centavos: 3500,
      taxa_conversao: 1,
    });
  });

  it("negócio fora da janela não conta; ganho de negócio criado antes da janela conta só como venda", () => {
    const r = montarConversaoPorAnuncio({
      contatos: [
        contato("contato-1", anuncio("120210000000000001", "Promo")),
        contato("contato-2", anuncio("120210000000000002", "Outro")),
      ],
      negocios: [
        negocio({
          id: "negocio-fora",
          contact_id: "contato-1",
          status: "lost",
          created_at: "2026-10-01T00:00:00.000Z",
        }),
        negocio({
          id: "negocio-ganho-antes",
          contact_id: "contato-1",
          status: "won",
          value_cents: 3000,
          created_at: "2026-08-25T12:00:00.000Z",
          closed_at: "2026-09-03T12:00:00.000Z",
        }),
        negocio({
          id: "negocio-proposta-sem-fechar",
          contact_id: "contato-2",
          status: "open",
          created_at: "2026-09-20T12:00:00.000Z",
        }),
      ],
      janela: JANELA,
      moedaDaOrganizacao: "BRL",
    });

    expect(r.por_anuncio.find((l) => l.ad_id === "120210000000000001")).toMatchObject({
      contatos: 1,
      propostas: 0,
      vendas: 1,
      valor_fechado_centavos: 3000,
      taxa_conversao: 1,
    });
    expect(r.por_anuncio.find((l) => l.ad_id === "120210000000000002")).toMatchObject({
      contatos: 1,
      propostas: 1,
      vendas: 0,
      valor_fechado_centavos: 0,
      taxa_conversao: 0,
    });
    expect(r.total).toMatchObject({ contatos: 2, propostas: 1, vendas: 1, valor_fechado_centavos: 3000 });
  });

  it("venda em outra moeda conta como venda mas não entra no valor fechado da moeda da organização", () => {
    const r = montarConversaoPorAnuncio({
      contatos: [contato("contato-1", anuncio("120210000000000001", "Promo"))],
      negocios: [
        negocio({
          id: "negocio-brl",
          contact_id: "contato-1",
          status: "won",
          value_cents: 1000,
          currency: "BRL",
          closed_at: "2026-09-05T12:00:00.000Z",
        }),
        negocio({
          id: "negocio-usd",
          contact_id: "contato-1",
          status: "won",
          value_cents: 9999,
          currency: "USD",
          closed_at: "2026-09-06T12:00:00.000Z",
        }),
      ],
      janela: JANELA,
      moedaDaOrganizacao: "brl",
    });

    expect(r.por_anuncio[0]).toMatchObject({
      vendas: 1,
      valor_fechado_centavos: 1000,
    });
    expect(r.total.valor_fechado_centavos).toBe(1000);
  });

  it("negócio não comercial (#4191) não conta como proposta nem como venda, como no funil", () => {
    const r = montarConversaoPorAnuncio({
      contatos: [contato("contato-1", anuncio("120210000000000001", "Promo"))],
      negocios: [
        negocio({
          id: "golpe",
          contact_id: "contato-1",
          status: "won",
          value_cents: 5000,
          closed_at: "2026-09-15T12:00:00.000Z",
          nao_comercial_em: "2026-09-16T12:00:00.000Z",
        }),
      ],
      janela: JANELA,
      moedaDaOrganizacao: "BRL",
    });

    expect(r.total).toMatchObject({
      contatos: 1,
      propostas: 0,
      vendas: 0,
      valor_fechado_centavos: 0,
      taxa_conversao: 0,
    });
  });
});
