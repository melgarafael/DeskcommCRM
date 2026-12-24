import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import type { ConexaoExternaRow } from "@/hooks/external-db/useConexoesExternas";
import type * as UseConexoesExternasModule from "@/hooks/external-db/useConexoesExternas";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

const sampleRow: ConexaoExternaRow = {
  id: "conn-1",
  organization_id: "org-1",
  label: "Postgres Staging",
  host: "localhost",
  port: 5432,
  database_name: "app",
  username: "reader",
  ssl_mode: "disable",
  enabled: true,
  max_rows: 100,
  max_filters: 5,
  max_response_bytes: 65536,
  customer_key_column: "customer_id",
  customer_key_kind: null,
  last_tested_at: null,
  last_test_ok: true,
  last_test_error: null,
  source_mode: "all",
  sources_count: 0,
  db_type: "postgres",
  last_test_aviso: null,
  created_by: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

vi.mock("@/hooks/external-db/useConexoesExternas", async (importOriginal) => {
  const actual = await importOriginal<typeof UseConexoesExternasModule>();
  return {
    ...actual,
    useConexoesExternas: () => ({ data: [sampleRow], isLoading: false }),
  };
});

import { ListaDeConexoes } from "@/app/app/integracao-dados/_components/ListaDeConexoes";

describe("Dados externos — dica nos botões de ação", () => {
  it("os botões Editar e Remover exibem title igual ao aria-label", () => {
    render(<ListaDeConexoes initialData={[sampleRow]} canWrite />);

    const editar = screen.getByRole("button", { name: "Editar" });
    const remover = screen.getByRole("button", { name: "Remover" });

    expect(editar.getAttribute("title")).toBe(editar.getAttribute("aria-label"));
    expect(editar.getAttribute("title")).toBe("Editar");
    expect(remover.getAttribute("title")).toBe(remover.getAttribute("aria-label"));
    expect(remover.getAttribute("title")).toBe("Remover");
  });
});
