/**
 * O cartão "Passaram para uma pessoa" diz desde quando a conta vale: a passagem só passou
 * a ser registrada numa data, e um período anterior a ela não pode ler como "0%" exato.
 */
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const uso = vi.hoisted(() => ({ desde: null as string | null | undefined, taxa: 0.12 as number | null }));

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
        handoff_rate: uso.taxa,
        passagens_registro_desde: uso.desde,
      },
      by_kind: {},
    },
  }),
}));

import { UsageDashboardClient } from "@/app/app/ai/usage/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function cartao(taxa: number | null, desde: string | null | undefined, locale = "pt-BR"): string {
  uso.taxa = taxa;
  uso.desde = desde;
  render(
    <IdiomaProvider locale={locale}>
      <UsageDashboardClient agents={[]} initial={{}} />
    </IdiomaProvider>,
  );
  return screen.getByText(/para uma pessoa|a una persona/).parentElement?.textContent ?? "";
}

it("registro que começou no meio do período: traço e o aviso, com a data no dia UTC", () => {
  // 22h30 do dia 1 em São Paulo já é dia 2 em UTC.
  expect(cartao(null, "2026-07-01T22:30:00-03:00")).toContain(
    "—Este registro começou em 02/07/2026. Para ver a taxa, escolha um período a partir dessa data.",
  );
});

it("período inteiro anterior ao registro: traço, nunca 0,00%", () => {
  expect(cartao(null, "2026-07-04T00:00:00+00:00")).toContain("—Neste período este registro ainda não existia.");
});

it("registro que começou no primeiro dia do período: a taxa e desde quando ela conta", () => {
  expect(cartao(0.12, "2026-07-01T15:00:00+00:00")).toContain(
    "12.00%Contado desde 01/07/2026. Antes disso, este registro não existia.",
  );
});

it.each([null, undefined, "2026-07-01T00:00:00+00:00"])("%s: a taxa, sem aviso", (desde) => {
  const texto = cartao(0.12, desde);
  expect(texto).toContain("12.00%das mensagens recebidas");
  expect(texto).not.toContain("registro");
});

it("em espanhol, o aviso sai em espanhol", () => {
  expect(cartao(null, "2026-07-02T09:00:00Z", "es")).toContain("Este registro comenzó el 2/7/2026.");
});
