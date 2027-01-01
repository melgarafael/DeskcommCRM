import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

import type { UsageSeries } from "@/app/api/v1/admin/usage/route";
import { UsageCharts } from "@/components/admin/usage/UsageCharts";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { carregarCatalogo } from "@/lib/i18n/catalogos";

// O ambiente de teste não desenha gráficos: o recharts vira componentes simples
// que expõem o que `tickFormatter` e `formatter` devolvem para 1234.
vi.mock("recharts", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ResponsiveContainer: Passa,
    AreaChart: Passa,
    Area: () => null,
    XAxis: () => null,
    CartesianGrid: () => null,
    YAxis: ({ tickFormatter }: { tickFormatter?: (v: number, i: number) => string }) => (
      <span data-testid="eixo-y">{tickFormatter?.(1234, 0)}</span>
    ),
    Tooltip: ({ formatter }: { formatter?: (v: number) => [string, string] }) => (
      <span data-testid="dica">{formatter?.(1234)?.join("|")}</span>
    ),
  };
});

const series: UsageSeries = {
  messages: [{ date: "2026-01-01", count: 1234 }],
  ai_cost: [],
  ai_tokens: [{ date: "2026-01-01", tokens: 1234 }],
} as UsageSeries;

it.each([
  { locale: "en", numero: "1,234", tokens: "Tokens" },
  { locale: "pt-BR", numero: "1.234", tokens: "Tokens" },
] as const)(
  "formata os números dos gráficos de uso em $locale",
  async ({ locale, numero, tokens }) => {
    await carregarCatalogo(locale);
    render(
      <IdiomaProvider locale={locale}>
        <UsageCharts series={series} />
      </IdiomaProvider>,
    );

    // Primeiro eixo: mensagens. O eixo de tokens usa as abreviações k/M, que não mudam.
    expect(screen.getAllByTestId("eixo-y")[0]).toHaveTextContent(numero);
    const dicas = screen.getAllByTestId("dica").map((el) => el.textContent);
    expect(dicas).toContain(`${numero}|${locale === "en" ? "Messages" : "Mensagens"}`);
    expect(dicas).toContain(`${numero}|${tokens}`);
  },
);
