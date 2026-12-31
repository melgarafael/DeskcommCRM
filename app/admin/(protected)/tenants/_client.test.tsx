import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ usePage: vi.fn() }));
vi.mock("@/hooks/useAdminTenants", () => ({ useAdminTenantsPage: mocks.usePage }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/components/admin/tenants/TenantsFilters", () => ({ TenantsFilters: () => null }));
vi.mock("@/components/admin/tenants/TenantRowActions", () => ({
  TenantRowActions: () => <button>Suspender empresa anterior</button>,
}));
import { TenantsClient } from "./_client";

describe("troca de página e filtros de tenants", () => {
  it("oculta dados e ações da consulta anterior enquanto carrega os novos dados", () => {
    mocks.usePage.mockReturnValue({
      isLoading: false,
      isError: false,
      isFetching: true,
      isPlaceholderData: true,
      data: {
        data: [
          {
            id: "org",
            slug: "anterior",
            display_name: "Empresa anterior",
            status: "active",
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        meta: { total: 1, page: 1, total_pages: 1 },
      },
    });
    render(<TenantsClient />);
    expect(screen.queryByText("Empresa anterior")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Suspender empresa anterior" }),
    ).not.toBeInTheDocument();
  });
});
