import { describe, expect, it } from "vitest";

import { destinoProprio, sessaoDeVoz } from "./destino-da-voz";

const AGENTE = { modelo: "gpt-realtime-mini", apiKey: "chave-openai" };
const AZURE = "https://recurso.openai.azure.com/openai/v1";

describe("destino da voz", () => {
  it("sem endereço próprio, abre na OpenAI com a chave e o modelo do agente", () => {
    expect(destinoProprio({ VOICE_REALTIME_BASE_URL: "  " })).toBeNull();
    // `.env` antigo ou novo com as três vazias: segue na OpenAI, sem erro.
    expect(
      destinoProprio({ VOICE_REALTIME_BASE_URL: "", VOICE_REALTIME_API_KEY: "", VOICE_REALTIME_MODEL: "" }),
    ).toBeNull();
    expect(sessaoDeVoz(AGENTE, null)).toEqual({
      url: "wss://api.openai.com/v1/realtime?model=gpt-realtime-mini",
      headers: { Authorization: "Bearer chave-openai" },
      modelo: "gpt-realtime-mini",
    });
  });

  it("no Azure, manda a chave do recurso em api-key e nunca a da OpenAI", () => {
    const proprio = destinoProprio({
      VOICE_REALTIME_BASE_URL: `${AZURE}/`,
      VOICE_REALTIME_API_KEY: "chave-azure",
      VOICE_REALTIME_MODEL: "voz crm",
    });
    const sessao = sessaoDeVoz(AGENTE, proprio);
    expect(sessao).toEqual({
      url: "wss://recurso.openai.azure.com/openai/v1/realtime?model=voz+crm",
      headers: { "api-key": "chave-azure" },
      modelo: "voz crm",
    });
    expect(JSON.stringify(sessao)).not.toContain("chave-openai");
  });

  it("em outro serviço, usa Bearer e, sem modelo próprio, o do agente", () => {
    const proprio = destinoProprio({
      VOICE_REALTIME_BASE_URL: "https://voz.exemplo.com/v1",
      VOICE_REALTIME_API_KEY: "outra",
    });
    expect(sessaoDeVoz(AGENTE, proprio)).toEqual({
      url: "wss://voz.exemplo.com/v1/realtime?model=gpt-realtime-mini",
      headers: { Authorization: "Bearer outra" },
      modelo: "gpt-realtime-mini",
    });
  });

  it.each([
    ["sem chave", { VOICE_REALTIME_BASE_URL: AZURE }, /exige VOICE_REALTIME_API_KEY/],
    ["sem https", { VOICE_REALTIME_BASE_URL: "http://voz.local/v1", VOICE_REALTIME_API_KEY: "x" }, /https/],
    ["endereço inválido", { VOICE_REALTIME_BASE_URL: "recurso", VOICE_REALTIME_API_KEY: "x" }, /válido/],
    ["com api-version", { VOICE_REALTIME_BASE_URL: `${AZURE}?api-version=1`, VOICE_REALTIME_API_KEY: "x" }, /parâmetros/],
    ["chave sem endereço", { VOICE_REALTIME_API_KEY: "chave-azure" }, /exigem VOICE_REALTIME_BASE_URL/],
    ["modelo sem endereço", { VOICE_REALTIME_BASE_URL: " ", VOICE_REALTIME_MODEL: "voz-crm" }, /exigem VOICE_REALTIME_BASE_URL/],
  ])("recusa no boot: %s", (_caso, env, motivo) => {
    expect(() => destinoProprio(env)).toThrow(motivo);
  });
});
