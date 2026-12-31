import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import type { UsageTenantRow } from "@/app/api/v1/admin/usage/route";
import { UsageTable } from "@/components/admin/usage/UsageTable";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { carregarCatalogo } from "@/lib/i18n/catalogos";

const row: UsageTenantRow = {
  organization_id: "synthetic",
  tenant_name: "Empresa fictícia",
  tenant_slug: "fixture",
  messages_count: 1234,
  conversations_count: 2345,
  ai_invocations_count: 3456,
  ai_tokens_total: 4567890,
  ai_cost_cents: 123,
  ai_unpriced_count: 0,
  agent_name: null,
};

it.each([
  { locale: "en", valores: ["1,234", "2,345", "3,456", "4,567,890"] },
  { locale: "pt-BR", valores: ["1.234", "2.345", "3.456", "4.567.890"] },
] as const)("formata as quatro contagens de uso por tenant em $locale", async ({ locale, valores }) => {
  await carregarCatalogo(locale);
  render(
    <IdiomaProvider locale={locale}>
      <UsageTable tenants={[row]} range="30d" />
    </IdiomaProvider>,
  );

  for (const valor of valores) {
    expect(screen.getByRole("cell", { name: valor })).toBeInTheDocument();
  }
});
