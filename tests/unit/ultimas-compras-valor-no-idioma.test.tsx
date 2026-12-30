/**
 * O valor de "Últimas compras" segue o idioma do painel (issue #7314).
 *
 * A moeda é a do negócio nos dois casos; só a escrita do número muda.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { UltimasCompras } from "@/components/contacts/UltimasCompras";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { montarCompras } from "@/lib/leads/compras-do-contato";

const compras = montarCompras([
  {
    id: "l-1",
    pipeline_id: "p-1",
    title: "Pacote Miami",
    status: "won",
    value_cents: 123_456,
    currency: "USD",
    closed_at: "2026-05-10T12:00:00Z",
    custom_fields: {},
    crm_pipelines: { settings: { fields: [] } },
  },
]);

describe("valor de Últimas compras no idioma do painel", () => {
  it.each([
    { locale: "en" as const, valor: "1,234.56" },
    { locale: "pt-BR" as const, valor: "1.234,56" },
  ])("em $locale mostra $valor", ({ locale, valor }) => {
    render(
      <IdiomaProvider locale={locale}>
        <UltimasCompras compras={compras} />
      </IdiomaProvider>,
    );
    expect(screen.getByTestId("compra-valor")).toHaveTextContent(valor);
  });
});
