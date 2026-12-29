/** O gráfico diário não desenha 0% nos dias em que a passagem ainda não era registrada. */
import { cloneElement, type ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

import type { UsagePayload } from "@/lib/ai/usage/aggregate";

// O jsdom não mede: sem largura e altura o gráfico não desenha nada.
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ResponsiveContainer: ({ children }: { children: ReactElement<{ width?: number; height?: number }> }) =>
    cloneElement(children, { width: 400, height: 200 }),
}));

import { UsageChart } from "./UsageChart";

function desenha(valores: Array<number | null>) {
  const series = {
    cost_cents: [],
    total_tokens: [],
    p50_latency_ms: [],
    p95_latency_ms: [],
    handoff_rate: valores.map((value, i) => ({ day: `2026-07-0${i + 1}`, value })),
  };
  const { container } = render(<UsageChart payload={{ series } as unknown as UsagePayload} />);
  return {
    linha: container.querySelector(".recharts-line-curve")?.getAttribute("d") ?? "",
    pontos: container.querySelectorAll("circle.recharts-line-dot").length,
  };
}

it("a linha começa no primeiro dia coberto, sem 0% nos anteriores", () => {
  const xInicial = (valores: Array<number | null>) => Number(/^M([\d.]+),/.exec(desenha(valores).linha)?.[1]);
  const semBuraco = xInicial([0, 0, 0.1]);
  expect(semBuraco).toBeGreaterThan(0);
  expect(xInicial([null, 0, 0.1])).toBeGreaterThan(semBuraco);
});

it("um dia coberto só, no fim do período, aparece como ponto", () => {
  expect(desenha([null, null, 0.1]).pontos).toBe(1);
});

it("com linha para mostrar, nenhum ponto", () => {
  expect(desenha([null, 0, 0.1]).pontos).toBe(0);
});
