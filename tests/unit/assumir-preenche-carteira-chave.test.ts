import { describe, expect, it } from "vitest";

import {
  assumirPreencheCarteira,
  atendimentoConfigPatchSchema,
  mesclarSettingsDeAtendimento,
  routingConfigSchema,
} from "@/lib/schemas/routing";

describe("a chave claim_fills_empty_carteira (assumir preenche a carteira)", () => {
  it("desligada de fábrica", () => {
    expect(routingConfigSchema.parse({}).claim_fills_empty_carteira).toBe(false);
  });

  it("o leitor só liga com o booleano true e nunca lança", () => {
    expect(assumirPreencheCarteira({ routing: { claim_fills_empty_carteira: true } })).toBe(true);
    for (const ruim of [undefined, null, "x", {}, { routing: null }, { routing: "x" }, { routing: { claim_fills_empty_carteira: "true" } }, { routing: { claim_fills_empty_carteira: 1 } }]) {
      expect(assumirPreencheCarteira(ruim)).toBe(false);
    }
  });

  it("corpo antigo (sem a chave) preserva o que já valia, ligado ou desligado", () => {
    const antigo = atendimentoConfigPatchSchema.parse({ mode: "round_robin", max_retries: 3, backoff_seconds: 30 });
    const ligado = mesclarSettingsDeAtendimento({ routing: { claim_fills_empty_carteira: true } }, antigo);
    expect(ligado.routing.claim_fills_empty_carteira).toBe(true);
    const desligado = mesclarSettingsDeAtendimento({}, antigo);
    expect(desligado.routing.claim_fills_empty_carteira).toBe(false);
  });

  it("o corpo novo liga e desliga", () => {
    const base = { mode: "round_robin", max_retries: 3, backoff_seconds: 30 } as const;
    const liga = mesclarSettingsDeAtendimento({}, atendimentoConfigPatchSchema.parse({ ...base, claim_fills_empty_carteira: true }));
    expect(liga.routing.claim_fills_empty_carteira).toBe(true);
    const desliga = mesclarSettingsDeAtendimento(liga.settings, atendimentoConfigPatchSchema.parse({ ...base, claim_fills_empty_carteira: false }));
    expect(desliga.routing.claim_fills_empty_carteira).toBe(false);
  });
});
