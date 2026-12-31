import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import type { UsageTenantRow } from "@/app/api/v1/admin/usage/route";
import { UsageTable } from "./UsageTable";

afterEach(cleanup);

const tenant = (n: number): UsageTenantRow => ({
  organization_id: `org-${n}`,
  tenant_name: `Empresa ${n}`,
  tenant_slug: `empresa-${n}`,
  messages_count: n,
  ai_invocations_count: 0,
  ai_tokens_total: 0,
  ai_cost_cents: 0,
  conversations_count: 0,
  agent_name: null,
});

it("mostra 20 tenants por página, com o total da lista e navegação", () => {
  render(<UsageTable tenants={Array.from({ length: 45 }, (_, i) => tenant(i + 1))} range="30d" />);

  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 1–20 de 45");
  expect(screen.getByText("Empresa 20")).toBeInTheDocument();
  expect(screen.queryByText("Empresa 21")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Última página" }));
  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 41–45 de 45");
  expect(screen.getByText("Empresa 45")).toBeInTheDocument();
  expect(screen.queryByText("Empresa 1")).not.toBeInTheDocument();
});

it("se o período novo encolhe a lista, cai na última página que existe em vez de mostrar vazio", () => {
  const { rerender } = render(
    <UsageTable tenants={Array.from({ length: 45 }, (_, i) => tenant(i + 1))} range="30d" />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Última página" }));
  rerender(<UsageTable tenants={Array.from({ length: 5 }, (_, i) => tenant(i + 1))} range="7d" />);
  expect(screen.getByText("Empresa 5")).toBeInTheDocument();
  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 1–5 de 5");
});

it("mostra as chamadas na reserva da assinatura só quando há alguma", () => {
  const { rerender } = render(
    <UsageTable tenants={[{ ...tenant(1), ai_reserva_da_assinatura_count: 2 }]} range="30d" />,
  );
  expect(screen.getByText("2 chamadas na reserva da assinatura")).toBeInTheDocument();

  rerender(
    <UsageTable tenants={[{ ...tenant(1), ai_reserva_da_assinatura_count: 0 }]} range="30d" />,
  );
  expect(screen.queryByText(/chamadas na reserva da assinatura/)).not.toBeInTheDocument();
});
