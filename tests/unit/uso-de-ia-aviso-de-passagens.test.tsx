/**
 * O cartão "Passaram para uma pessoa" diz desde quando a conta vale: a passagem só passou
 * a ser registrada numa data, e um período anterior a ela não pode ler como "0%" exato.
 */
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const uso = vi.hoisted(() => ({ desde: null as string | null | undefined }));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/ai/UsageFilters", () => ({ UsageFilters: () => null }));
vi.mock("@/components/ai/UsageChart", () => ({ UsageChart: () => null }));
vi.mock("@/hooks/ai/useAiUsage", () => ({
  useAiUsage: () => ({
    isLoading: false,
    data: {
      range: { from: "2026-07-01", to: "2026-07-03" },
      totals: {
        cost_cents: 0,
        total_tokens: 0,
        invocations: 0,
        input_tokens: 0,
        cache_read_tokens: 0,
        cache_hit_rate: 0,
        cacheable_input_tokens: 0,
        cacheable_cache_read_tokens: 0,
        cacheable_invocations: 0,
        agent_turns: 0,
        avg_cost_per_turn_cents: null,
        p50_latency_ms: 0,
        p95_latency_ms: 0,
        handoff_rate: 0.12,
        passagens_registro_desde: uso.desde,
      },
      by_kind: {},
    },
  }),
}));

import { UsageDashboardClient } from "@/app/app/ai/usage/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function cartao(desde: string | null | undefined, locale = "pt-BR"): string {
  uso.desde = desde;
  render(
    <IdiomaProvider locale={locale}>
      <UsageDashboardClient agents={[]} initial={{}} />
    </IdiomaProvider>,
  );
  return screen.getByText("12.00%").parentElement?.textContent ?? "";
}

it("registro que começou no meio do período: a data vem logo abaixo do número, no dia UTC", () => {
  // 22h30 do dia 1 em São Paulo já é dia 2 em UTC.
  expect(cartao("2026-07-01T22:30:00-03:00")).toContain(
    "12.00%Contado desde 02/07/2026. Antes disso, este registro não existia.",
  );
});

it("período inteiro anterior: a função devolve o fim já com o milissegundo", () => {
  expect(cartao("2026-07-04T00:00:00+00:00")).toContain("12.00%Neste período este registro ainda não existia.");
});

it.each([null, undefined])("%s: nenhum aviso", (desde) => {
  expect(cartao(desde)).not.toContain("registro");
});

it("em espanhol, o aviso sai em espanhol", () => {
  expect(cartao("2026-07-02T09:00:00Z", "es")).toContain("Contado desde el 2/7/2026.");
});
