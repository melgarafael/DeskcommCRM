import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { IncidentsTable, IncidentsTableSkeleton } from "./IncidentsTable";
import type { AdminIncidentRow } from "@/hooks/useAdminIncidents";
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => undefined }));
it("encaminha ordenação e navegação dos incidentes ao servidor", () => {
  const row: AdminIncidentRow = {
    id: "i",
    organization_id: null,
    type: "erro",
    severity: "warning",
    payload: {},
    status: "open",
    acknowledged_at: null,
    acknowledged_by: null,
    resolved_at: null,
    resolved_by: null,
    resolution_note: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    tenant_name: null,
    tenant_slug: null,
  };
  const ordenar = vi.fn(),
    pagina = vi.fn();
  render(
    <IncidentsTable
      data={[row]}
      pagina={1}
      tamanho={20}
      total={21}
      totalDePaginas={2}
      carregando={false}
      direcao="asc"
      onOrdenar={ordenar}
      onPagina={pagina}
      onTamanho={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Tipo/ }));
  expect(ordenar).toHaveBeenCalledWith("type");
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(pagina).toHaveBeenCalledWith(2);
});

it("renderiza o esqueleto enquanto os incidentes carregam", () => {
  render(<IncidentsTableSkeleton />);
  expect(screen.getByRole("columnheader", { name: "Quando" })).toBeInTheDocument();
});
