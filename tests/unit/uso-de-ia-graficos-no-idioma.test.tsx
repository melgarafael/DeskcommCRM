/**
 * Os gráficos de "Uso e orçamento" seguem o idioma do painel (#7033).
 *
 * Os cartões já liam o idioma (#6955), mas três cantos do `UsageChart` tinham
 * `"pt-BR"` escrito à mão: o `formatNumber` da dica de tokens e os dois números
 * do gráfico de tempo (eixo e dica). Com o painel em inglês, o token saía
 * «1.234.567» em vez de «1,234,567», e o tempo saía «17,6 s» em vez de «17.6 s».
 *
 * O gráfico não desenha no jsdom: em vez de montar o SVG, trocamos o `Tooltip`
 * e o `YAxis` do `recharts` por versões falsas que GUARDAM o `formatter` e o
 * `tickFormatter` recebidos — o teste pergunta a eles o que devolveriam.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const captura = vi.hoisted(() => ({
  idioma: "pt-BR",
  tooltips: [] as Array<Record<string, unknown>>,
  eixos: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({
  useTagDeIdioma: () => captura.idioma,
}));

// Falsos Tooltip/YAxis que guardam as props; o resto do recharts não precisa
// existir porque o que se mede aqui é o FORMATO do número, não o desenho.
vi.mock("recharts", async (importOriginal) => {
  const real = await importOriginal<typeof import("recharts")>();
  return {
    ...real,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    LineChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Line: () => null,
    XAxis: () => null,
    CartesianGrid: () => null,
    Legend: () => null,
    YAxis: (props: Record<string, unknown>) => {
      captura.eixos.push(props);
      return null;
    },
    Tooltip: (props: Record<string, unknown>) => {
      captura.tooltips.push(props);
      return null;
    },
  };
});

import { UsageChart } from "@/components/ai/UsageChart";
import type { UsagePayload } from "@/lib/ai/usage/aggregate";

function payload(): UsagePayload {
  return {
    range: { from: "2026-12-20", to: "2026-12-20" },
    totals: {},
    series: {
      cost_cents: [],
      total_tokens: [{ day: "2026-12-20", value: 1_234_567 }],
      p50_latency_ms: [{ day: "2026-12-20", value: 17_621 }],
      p95_latency_ms: [{ day: "2026-12-20", value: 17_621 }],
      handoff_rate: [],
    },
    by_kind: {},
  } as unknown as UsagePayload;
}

/** A dica de tokens é a que devolve o par [número, "Tokens"]. */
function dicaDeTokens(): Array<[string, string]> {
  const props = captura.tooltips.find((p) => typeof p.formatter === "function") as {
    formatter: (value: unknown) => [string, string];
  };
  return [props.formatter(1_234_567)];
}

/** O gráfico de tempo: a dica divide ms por 1.000 e junta o " s". */
function dicaDeTempo(): Array<[string, unknown]> {
  const props = captura.tooltips.filter((p) => typeof p.formatter === "function")[1] as {
    formatter: (value: unknown, name: unknown) => [string, unknown];
  };
  return [props.formatter(17_621, "a maioria responde em")];
}

/** O eixo do gráfico de tempo (largura 40 no componente). */
function eixoDeTempo(): string[] {
  const props = captura.eixos.find((p) => p.width === 40) as {
    tickFormatter: (value: number) => string;
  };
  return [props.tickFormatter(1_234_567)];
}

beforeEach(() => {
  captura.idioma = "pt-BR";
  captura.tooltips = [];
  captura.eixos = [];
});

describe("gráficos de Uso e orçamento no idioma do painel (#7033)", () => {
  it("com o painel em inglês, tokens usa vírgula e tempo usa ponto", () => {
    captura.idioma = "en-US";
    render(<UsageChart payload={payload()} />);
    expect(dicaDeTokens()).toEqual([["1,234,567", "Tokens"]]);
    expect(dicaDeTempo()[0]?.[0]).toBe("17.6 s");
    expect(eixoDeTempo()).toEqual(["1,235"]);
  });

  it("em português, continua tudo com ponto", () => {
    render(<UsageChart payload={payload()} />);
    expect(dicaDeTokens()).toEqual([["1.234.567", "Tokens"]]);
    expect(dicaDeTempo()[0]?.[0]).toBe("17,6 s");
    expect(eixoDeTempo()).toEqual(["1.235"]);
  });
});
