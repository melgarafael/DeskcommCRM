/** O gráfico diário não desenha 0% nos dias em que a passagem ainda não era registrada. */
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

import type { UsagePayload } from "@/lib/ai/usage/aggregate";

const visto = vi.hoisted(() => ({ dados: [] as unknown[] }));
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
  LineChart: ({ data }: { data: unknown }) => {
    visto.dados.push(data);
    return null;
  },
}));

import { UsageChart } from "./UsageChart";

it("dia anterior ao registro fica sem ponto; dia coberto sem passagem é 0", () => {
  const series = {
    cost_cents: [],
    total_tokens: [],
    p50_latency_ms: [],
    p95_latency_ms: [],
    handoff_rate: [
      { day: "2026-07-01", value: null },
      { day: "2026-07-02", value: 0 },
      { day: "2026-07-03", value: 0.1 },
    ],
  };
  render(<UsageChart payload={{ series } as unknown as UsagePayload} />);
  expect(visto.dados).toEqual([
    [
      { day: "2026-07-01", pct: null },
      { day: "2026-07-02", pct: 0 },
      { day: "2026-07-03", pct: 10 },
    ],
  ]);
});
