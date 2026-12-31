/**
 * ADMIN › SAÚDE DA ORGANIZAÇÃO: CARTÃO DE ATRASO DA AUDITORIA SEGUE O IDIOMA (#5797).
 *
 * Em `HealthGrid`, o título do cartão de auditoria ("Audit Lag") e a linha de
 * detalhe ("Lag") estavam escritos em inglês e não passavam por `t()`, enquanto
 * os demais cartões e rótulos já seguiam o idioma da tela.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import type { TenantHealthResponse } from "@/app/api/v1/admin/tenants/[id]/health/route";
import { HealthGrid } from "@/components/admin/tenants/HealthGrid";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const healthFixture: TenantHealthResponse = {
  waha: { sessions: [], overall_status: "ok" },
  nuvemshop: {
    connected: false,
    expires_at: null,
    last_synced_at: null,
    days_until_expiry: null,
    status: "warning",
  },
  ai: {
    consumed_cents: 0,
    budget_cents: null,
    percent_used: null,
    enforcement_mode: "off",
    status: "ok",
  },
  audit: {
    last_at: "2026-12-01T12:00:00.000Z",
    lag_seconds: 120,
    status: "ok",
  },
};

function renderInLocale(locale: "pt-BR" | "es") {
  return render(
    <IdiomaProvider locale={locale}>
      <HealthGrid health={healthFixture} />
    </IdiomaProvider>,
  );
}

describe("Admin › Saúde da organização: cartão de atraso da auditoria no idioma", () => {
  it("em português, exibe Atraso da auditoria e Atraso", () => {
    renderInLocale("pt-BR");

    expect(screen.getByText("Atraso da auditoria")).toBeInTheDocument();
    expect(screen.getByText("Atraso")).toBeInTheDocument();
    expect(screen.queryByText("Audit Lag")).toBeNull();
    expect(screen.queryByText("Lag")).toBeNull();
    expect(screen.getByText("WAHA")).toBeInTheDocument();
    expect(screen.getByText("Nuvemshop")).toBeInTheDocument();
  });

  it("em espanhol, exibe Retraso de la auditoría e Retraso", () => {
    renderInLocale("es");

    expect(screen.getByText("Retraso de la auditoría")).toBeInTheDocument();
    expect(screen.getByText("Retraso")).toBeInTheDocument();
    expect(screen.queryByText("Audit Lag")).toBeNull();
    expect(screen.queryByText("Lag")).toBeNull();
    expect(screen.queryByText("Atraso da auditoria")).toBeNull();
    expect(screen.queryByText("Atraso")).toBeNull();
    expect(screen.getByText("WAHA")).toBeInTheDocument();
    expect(screen.getByText("Nuvemshop")).toBeInTheDocument();
  });
});
