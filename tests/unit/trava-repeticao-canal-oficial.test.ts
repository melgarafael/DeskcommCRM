import { describe, expect, it } from "vitest";
import { BEFORE_SEND_GATES, type GateContext } from "@/lib/agent-engine/guardrails/before-send";
import { hashNormalized, normalizeCopy } from "@/lib/agent-engine/spinning/engine";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
const gate = BEFORE_SEND_GATES.find((g) => g.name === "spinning")!;
const TEXTO = "Ola! Aqui e a Ari, da Macro Construtora, sobre o Altus America";
function ctx(provider: GateContext["provider"]): GateContext {
  const n = normalizeCopy(TEXTO);
  return {
    now: new Date("2026-12-19T15:00:00Z"), body: TEXTO, optedOut: false, provider,
    pacing: { knobs: PACING_DEFAULTS, state: { lastSentAt: null, sentToday: 500, numberActivatedAt: null }, crmDailyLimit: 300 },
    spinning: { knobs: SPINNING_DEFAULTS, window: Array.from({ length: 20 }, () => ({ normalizedText: n, normalizedHash: hashNormalized(n) })) },
    promise: { table: null }, semanticPromise: null,
    disclosure: { template: null, isFirstOutbound: false, mode: "inject" },
    lgpd: null, casesEnabled: false, hasOpenCase: false, openedCaseThisTurn: false,
  };
}
describe("trava de repeticao x canal oficial", () => {
  it("oficial: iguais em massa passam", () => {
    expect(gate.evaluate(ctx("meta_cloud"))).toEqual({ pass: true, skipped: "not_applicable" });
  });
  it("nao oficial: continua vetando", () => {
    expect(gate.evaluate(ctx("waha")).pass).toBe(false);
  });
});
