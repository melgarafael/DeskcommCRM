import { describe, expect, it } from "vitest";

import { CHAVES_DE_UTM } from "@/lib/leads/origem-do-site";

import { SUFIXO_GOOGLE, SUFIXO_META } from "./contrato";

/**
 * O bloco da Meta em Links rastreáveis copia ESTA constante. O teste protege o
 * contrato que a tela promete: os seis parâmetros existem, o `utm_source` é o
 * macro de nome do site (não o literal "meta", que apagaria a rede de origem) e
 * o sufixo do Google continua exatamente como estava.
 */
const PARAMETROS_DA_META = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_adset",
  "utm_ad",
  "utm_placement",
] as const;

function chaves(texto: string): string[] {
  return texto.split("&").map((par) => par.split("=")[0] ?? "");
}

describe("SUFIXO_META", () => {
  it("carrega exatamente os parâmetros que a origem do contato lê", () => {
    expect(chaves(SUFIXO_META).sort()).toEqual([...PARAMETROS_DA_META].sort());
    expect(new Set(chaves(SUFIXO_META)).size).toBe(PARAMETROS_DA_META.length);
  });

  it("só usa chaves que a ingestão guarda (CHAVES_DE_UTM)", () => {
    // A lista acima é escrita à mão; esta conferência acompanha o consumidor real.
    for (const chave of new URLSearchParams(SUFIXO_META).keys()) {
      expect(CHAVES_DE_UTM as readonly string[]).toContain(chave);
    }
  });

  it("usa o macro de nome do site da Meta, e não o literal meta", () => {
    const parametros = new URLSearchParams(SUFIXO_META);
    expect(parametros.get("utm_source")).toBe("{{site_source_name}}");
    expect(SUFIXO_META).not.toMatch(/(?:^|&)utm_source=meta(?:&|$)/);
    expect(SUFIXO_META).not.toMatch(/\{\{\s|\s\}\}/);
  });

  it("aponta os macros de campanha, conjunto, anúncio e posicionamento", () => {
    const parametros = new URLSearchParams(SUFIXO_META);
    expect(parametros.get("utm_medium")).toBe("paid_social");
    expect(parametros.get("utm_campaign")).toBe("{{campaign.name}}");
    expect(parametros.get("utm_adset")).toBe("{{adset.name}}");
    expect(parametros.get("utm_ad")).toBe("{{ad.name}}");
    expect(parametros.get("utm_placement")).toBe("{{placement}}");
  });
});

describe("SUFIXO_GOOGLE", () => {
  it("não muda com a chegada do bloco da Meta", () => {
    expect(SUFIXO_GOOGLE).toBe(
      "utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_content={creative}&utm_term={keyword}&google_campaign_id={campaignid}&google_adgroup_id={adgroupid}&google_ad_id={creative}",
    );
  });
});
