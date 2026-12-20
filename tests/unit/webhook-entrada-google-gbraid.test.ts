/**
 * Issue #6417 — clique de iOS do Google Ads no webhook de entrada de formulário.
 *
 * O Google manda `gbraid` ou `wbraid` sem `gclid` em cliques de iOS. Até aqui
 * `CHAVES_DE_ANUNCIO` só tinha `gclid` e `extrairAtribuicaoDoInbound` decidia
 * a plataforma só por `fbclid`, `fbc` ou `gclid`: o lead entrava sem atribuição
 * ao Google e a venda nunca voltava ao Google Ads.
 *
 * A prova cobre a corrente de produção do formulário: `mapInboundPayload`
 * separa `source_metadata` de `custom_fields`, `extrairAtribuicaoDoInbound`
 * decide a plataforma e devolve o clique, e `identificadorParaUpload` prova que
 * `gclid` continua sendo o identificador de envio quando os dois vierem (e que
 * o `gbraid` sozinho NÃO é convertido em `gclid`).
 */
import { describe, expect, it } from "vitest";

import { extrairAtribuicaoDoInbound, mapInboundPayload } from "@/lib/webhooks/inbound";
import {
  identificadorParaUpload,
  lerIdentificadoresGoogle,
  type IdentificadoresGoogle,
} from "@/lib/plataformas-de-anuncio/google/identificadores";

/** Lê o conjunto de clique gravado no `bruto` da atribuição (vai para `ad_raw`). */
function idsDoBruto(bruto: Record<string, unknown> | undefined): IdentificadoresGoogle {
  const ids = lerIdentificadoresGoogle(bruto?.click_identifiers);
  if (!ids) throw new Error("atribuição sem click_identifiers válidos");
  return ids;
}

describe("webhook de entrada de formulário: gbraid e wbraid (#6417)", () => {
  it("só `gbraid`: vira google_ads, grava como veio e não inventa gclid", () => {
    const GBRAID = "GbraidDoIOS-AbC123";
    const mapeado = mapInboundPayload({
      name: "Ana",
      phone: "11 99876-5432",
      gbraid: GBRAID,
    });

    expect(mapeado.custom_fields).toEqual({});
    expect(mapeado.source_metadata).toEqual({ gbraid: GBRAID });

    const atribuicao = extrairAtribuicaoDoInbound(mapeado.source_metadata);
    expect(atribuicao).toMatchObject({
      plataforma: "google_ads",
      sourceId: GBRAID,
      bruto: expect.objectContaining({
        gbraid: GBRAID,
        click_identifiers: { gbraid: GBRAID },
      }),
    });
    expect(atribuicao?.bruto).not.toHaveProperty("gclid");

    const ids = idsDoBruto(atribuicao?.bruto);
    expect(ids).toEqual({ gbraid: GBRAID });
    expect(ids).not.toHaveProperty("gclid");
    expect(identificadorParaUpload(ids)).toEqual({ gbraid: GBRAID });
  });

  it("só `wbraid`: vira google_ads, grava como veio e não inventa gclid", () => {
    const WBRAID = "WbraidDoIOS-XyZ789";
    const mapeado = mapInboundPayload({
      name: "Bruno",
      phone: "11 99876-5432",
      wbraid: WBRAID,
    });

    expect(mapeado.custom_fields).toEqual({});
    expect(mapeado.source_metadata).toEqual({ wbraid: WBRAID });

    const atribuicao = extrairAtribuicaoDoInbound(mapeado.source_metadata);
    expect(atribuicao).toMatchObject({
      plataforma: "google_ads",
      sourceId: WBRAID,
      bruto: expect.objectContaining({
        wbraid: WBRAID,
        click_identifiers: { wbraid: WBRAID },
      }),
    });
    expect(atribuicao?.bruto).not.toHaveProperty("gclid");

    const ids = idsDoBruto(atribuicao?.bruto);
    expect(ids).toEqual({ wbraid: WBRAID });
    expect(ids).not.toHaveProperty("gclid");
    expect(identificadorParaUpload(ids)).toEqual({ wbraid: WBRAID });
  });

  it("`gclid` + `gbraid`: mantém `gclid` como identificador de envio e grava os dois", () => {
    const GCLID = "Cj0KCQjw-gclid-do-clique";
    const GBRAID = "GbraidDoIOS-MistoAbC";
    const mapeado = mapInboundPayload({
      name: "Carla",
      phone: "11 99876-5432",
      gclid: GCLID,
      gbraid: GBRAID,
    });

    expect(mapeado.custom_fields).toEqual({});
    expect(mapeado.source_metadata).toEqual({ gclid: GCLID, gbraid: GBRAID });

    const atribuicao = extrairAtribuicaoDoInbound(mapeado.source_metadata);
    expect(atribuicao).toMatchObject({
      plataforma: "google_ads",
      sourceId: GCLID,
      bruto: expect.objectContaining({
        gclid: GCLID,
        gbraid: GBRAID,
        click_identifiers: { gclid: GCLID, gbraid: GBRAID },
      }),
    });

    const ids = idsDoBruto(atribuicao?.bruto);
    // Data Manager recebe o conjunto; o caminho antigo (uploadClickConversions)
    // usa `identificadorParaUpload`, que prefere o `gclid`.
    expect(ids).toEqual({ gclid: GCLID, gbraid: GBRAID });
    expect(identificadorParaUpload(ids)).toEqual({ gclid: GCLID });
  });

  it("recusa macro não resolvida (`{gbraid}`, `{wbraid}`, `{gclid}`)", () => {
    for (const [chave, macro] of [
      ["gbraid", "{gbraid}"],
      ["wbraid", "{wbraid}"],
      ["gclid", "{gclid}"],
    ] as const) {
      const mapeado = mapInboundPayload({
        name: "Diego",
        phone: "11 99876-5432",
        [chave]: macro,
      });
      expect(mapeado.source_metadata).toEqual({});
      expect(mapeado.custom_fields).toEqual({});
      expect(extrairAtribuicaoDoInbound(mapeado.source_metadata)).toBeNull();
      expect(extrairAtribuicaoDoInbound({ [chave]: macro })).toBeNull();
    }
  });
});
