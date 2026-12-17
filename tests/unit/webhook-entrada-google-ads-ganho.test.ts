/**
 * Issue #6334 — lead do webhook de entrada com os IDs do Google Ads nas chaves
 * de anúncio precisa aparecer no Desempenho no Google e contar em "Ganho".
 *
 * A corrente é a da rota (`webhooks/in/[token]`): `mapInboundPayload` separa
 * `source_metadata` de `custom_fields`, `extrairAtribuicaoDoInbound` decide a
 * plataforma e `metadadosDaAtribuicao` completa o metadata do negócio. O painel
 * lê esse metadata por `normalizarMetadadosGoogle` e `acumularNegociosGoogle`
 * soma o ganho na conta+campanha. O teste percorre os quatro caminhos de
 * entrada (genérico, Elementor, RD Station e Respondi), que compartilham
 * `CHAVES_DE_ANUNCIO`.
 */
import { describe, expect, it } from "vitest";

import { extrairAtribuicaoDoInbound, mapInboundPayload } from "@/lib/webhooks/inbound";
import { mapElementorPayload } from "@/lib/webhooks/elementor";
import { mapRdStationPayload } from "@/lib/webhooks/rdstation";
import { mapRespondiPayload } from "@/lib/webhooks/respondi";
import { metadadosDaAtribuicao } from "@/lib/leads/atribuicao-de-anuncio";
import { normalizarMetadadosGoogle } from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";
import {
  acumularNegociosGoogle,
  type LinhaPainelGoogle,
} from "@/lib/plataformas-de-anuncio/google/painel";

const IDS_GOOGLE = {
  google_campaign_id: "90071992547409930001",
  google_adgroup_id: "456",
  google_ad_id: "789",
  google_customer_id: "123-456-7890",
} as const;

const IDS_GOOGLE_NORMALIZADOS = {
  google_campaign_id: "90071992547409930001",
  google_adgroup_id: "456",
  google_ad_id: "789",
  google_customer_id: "1234567890",
} as const;

describe("webhook de entrada com IDs do Google Ads", () => {
  it("genérico: IDs válidos viram metadata do negócio e contam em Ganho no painel", () => {
    const mapeado = mapInboundPayload({
      name: "Ana",
      phone: "11 99876-5432",
      gclid: "Cj0KCQjw-gclid-do-clique",
      utm_campaign: "pesquisa-implante",
      ...IDS_GOOGLE,
    });

    expect(mapeado.custom_fields).toEqual({});
    expect(mapeado.source_metadata).toEqual({
      gclid: "Cj0KCQjw-gclid-do-clique",
      utm_campaign: "pesquisa-implante",
      ...IDS_GOOGLE_NORMALIZADOS,
    });

    const atribuicao = extrairAtribuicaoDoInbound(mapeado.source_metadata);
    expect(atribuicao).toMatchObject({
      plataforma: "google_ads",
      sourceId: "Cj0KCQjw-gclid-do-clique",
      metadadosDaCampanha: IDS_GOOGLE_NORMALIZADOS,
    });

    // Mesma montagem da rota ao criar o negócio (linhas 1359-1363 da rota).
    const metadataDoNegocio: Record<string, unknown> = {
      ...mapeado.source_metadata,
      ...metadadosDaAtribuicao(atribuicao!),
      webhook_source_id: "fonte-1",
    };
    expect(metadataDoNegocio.ad_platform).toBe("google_ads");
    // `metadadosDaAtribuicao` zera TODA chave de campanha antes de aplicar as
    // que vieram: se as `utm_*` do envio não entrarem em `metadadosDaCampanha`,
    // o negócio perde o nome da campanha que a própria integração mandou.
    expect(metadataDoNegocio.utm_campaign).toBe("pesquisa-implante");
    expect(normalizarMetadadosGoogle(metadataDoNegocio)).toMatchObject(IDS_GOOGLE_NORMALIZADOS);

    // Linha como `lerPainelGoogle` a entrega ao painel (colunas achatadas).
    const linhas = new Map<string, LinhaPainelGoogle>();
    acumularNegociosGoogle(
      linhas,
      [
        {
          created_at: "2026-12-15T12:00:00Z",
          status: "won",
          currency: "BRL",
          value_cents: 50_000,
          utm_campaign: metadataDoNegocio.utm_campaign,
          google_customer_id: metadataDoNegocio.google_customer_id,
          google_campaign_id: metadataDoNegocio.google_campaign_id,
          google_adgroup_id: metadataDoNegocio.google_adgroup_id,
          google_ad_id: metadataDoNegocio.google_ad_id,
        },
      ],
      "America/Sao_Paulo",
      "BRL",
    );

    expect([...linhas.values()]).toMatchObject([
      {
        conta: "1234567890",
        campanha: "pesquisa-implante",
        campanhaId: "90071992547409930001",
        grupoId: "456",
        anuncioId: "789",
        negocios: 1,
        ganhos: 1,
        valorGanhoCentavos: 50_000,
      },
    ]);
  });

  it("IDs inválidos são descartados por normalizarMetadadosGoogle e o envio continua", () => {
    const mapeado = mapInboundPayload({
      name: "Bruno",
      phone: "11 99876-5432",
      gclid: "gclid-valido",
      google_campaign_id: "campanha-invalida",
      google_adgroup_id: "123",
      google_ad_id: "9".repeat(31),
      google_customer_id: "123",
    });

    expect(mapeado.name).toBe("Bruno");
    expect(mapeado.custom_fields).toEqual({});
    expect(mapeado.source_metadata).toEqual({
      gclid: "gclid-valido",
      google_adgroup_id: "123",
    });

    const atribuicao = extrairAtribuicaoDoInbound({
      gclid: "gclid-valido",
      google_campaign_id: "campanha-invalida",
      google_adgroup_id: "123",
      google_customer_id: "123",
    });
    expect(atribuicao?.bruto).toEqual({
      gclid: "gclid-valido",
      google_adgroup_id: "123",
    });
  });

  it.each([
    [
      "Elementor",
      mapElementorPayload({
        "form[id]": "form-1",
        "fields[name][id]": "name",
        "fields[name][type]": "text",
        "fields[name][value]": "Ana",
        "fields[gclid][id]": "gclid",
        "fields[gclid][type]": "hidden",
        "fields[gclid][value]": "gclid-elementor",
        "fields[google_campaign_id][id]": "google_campaign_id",
        "fields[google_campaign_id][type]": "hidden",
        "fields[google_campaign_id][value]": "42",
        "fields[google_customer_id][id]": "google_customer_id",
        "fields[google_customer_id][type]": "hidden",
        "fields[google_customer_id][value]": "1234567890",
      }),
    ],
    [
      "RD Station",
      mapRdStationPayload({
        leads: [
          {
            id: "rd-1",
            name: "Ana",
            last_conversion: {
              content: {
                gclid: "gclid-rd",
                google_campaign_id: "42",
                google_customer_id: "1234567890",
              },
            },
          },
        ],
      }),
    ],
    [
      "Respondi",
      mapRespondiPayload({
        form: { form_id: "form-1" },
        respondent: {
          answers: {
            "Qual é o seu nome?": "Ana",
            "Qual é o melhor WhatsApp para falarmos sobre essa análise?": "11 99876-5432",
            gclid: "gclid-respondi",
            google_campaign_id: "42",
            google_customer_id: "1234567890",
          },
        },
      }),
    ],
  ] as const)("%s: os IDs Google seguem o mesmo caminho para source_metadata", (_nome, mapeado) => {
    expect(mapeado.source_metadata).toMatchObject({
      google_campaign_id: "42",
      google_customer_id: "1234567890",
    });
    expect(mapeado.custom_fields).not.toHaveProperty("google_campaign_id");
    expect(mapeado.custom_fields).not.toHaveProperty("google_customer_id");
    expect(extrairAtribuicaoDoInbound(mapeado.source_metadata)).toMatchObject({
      plataforma: "google_ads",
      metadadosDaCampanha: {
        google_campaign_id: "42",
        google_customer_id: "1234567890",
      },
    });
  });
});
