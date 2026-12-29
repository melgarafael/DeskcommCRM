/**
 * O cartão "Tokens no período" da tela Uso de IA (#6866, saída 1).
 *
 * O total já vinha na resposta (`totals.total_tokens`) e só aparecia ponto a
 * ponto no gráfico: quem comprou "1 milhão de tokens por mês" não tinha onde ler
 * o consumo. Entrada e saída aparecem separadas porque têm preços diferentes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const uso = vi.hoisted(() => ({ totals: {} as Record<string, number | null>, idioma: "pt-BR" }));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => uso.idioma }));
vi.mock("@/components/ai/UsageFilters", () => ({ UsageFilters: () => null }));
vi.mock("@/components/ai/UsageChart", () => ({ UsageChart: () => null }));
vi.mock("@/hooks/ai/useAiUsage", () => ({
  useAiUsage: () => ({ isLoading: false, data: { range: { from: "2026-12-01", to: "2026-12-15" }, totals: uso.totals, by_kind: {} } }),
}));

import { UsageDashboardClient } from "@/app/app/ai/usage/_client";

function cartaoDeTokens(total: number, entrada: number): HTMLElement {
  uso.totals = {
    cost_cents: 8,
    total_tokens: total,
    invocations: 3,
    input_tokens: entrada,
    cache_read_tokens: 0,
    cache_hit_rate: 0,
    cacheable_input_tokens: 0,
    cacheable_cache_read_tokens: 0,
    cacheable_invocations: 0,
    agent_turns: 0,
    avg_cost_per_turn_cents: null,
    p50_latency_ms: 0,
    p95_latency_ms: 0,
    handoff_rate: 0,
  };
  render(<UsageDashboardClient agents={[]} initial={{}} />);
  return screen.getByText("Tokens no período").parentElement as HTMLElement;
}

beforeEach(() => {
  uso.idioma = "pt-BR";
});

describe("cartão Tokens no período (#6866)", () => {
  it("mostra o total por extenso, sem abreviar, com entrada e saída separadas", () => {
    const cartao = cartaoDeTokens(1_234_567, 1_200_000);
    expect(cartao).toHaveTextContent("1.234.567");
    expect(cartao).toHaveTextContent("1.200.000 de entrada (com o cache) · 34.567 de saída");
  });

  it("sem uso no período, mostra zero", () => {
    expect(cartaoDeTokens(0, 0)).toHaveTextContent("0 de entrada (com o cache) · 0 de saída");
  });

  it("com a tela em inglês, separa os milhares com vírgula (#6919)", () => {
    uso.idioma = "en-US";
    const cartao = cartaoDeTokens(1_234_567, 1_200_000);
    expect(cartao).toHaveTextContent("1,234,567");
    expect(cartao).toHaveTextContent("1,200,000 de entrada (com o cache) · 34,567 de saída");
  });
});
