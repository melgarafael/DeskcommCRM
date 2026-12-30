import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { ConexaoExternaRow, ResultadoDeTesteDaConexao } from "@/hooks/external-db/useConexoesExternas";

import { ListaDeConexoes } from "./ListaDeConexoes";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const reports: ConexaoExternaRow = {
  id: "reports",
  organization_id: "example",
  label: "Reports",
  host: "reports.example",
  port: 5432,
  database_name: "reports",
  username: "reader",
  ssl_mode: "require",
  enabled: true,
  max_rows: 100,
  max_filters: 5,
  max_response_bytes: 10000,
  customer_key_column: "customer_id",
  customer_key_kind: null,
  last_tested_at: null,
  last_test_ok: null,
  last_test_error: null,
  last_test_aviso: null,
  source_mode: "all",
  sources_count: 0,
  db_type: "postgres",
  created_by: null,
  created_at: "2026-12-28T00:00:00Z",
  updated_at: "2026-12-28T00:00:00Z",
};

it("blocks duplicate tests per connection until that connection's request finishes", async () => {
  const archive = { ...reports, id: "archive", label: "Archive" };
  const connections = [reports, archive];
  const reportsRequest = Promise.withResolvers<{ data: ResultadoDeTesteDaConexao }>();
  const archiveRequest = Promise.withResolvers<{ data: ResultadoDeTesteDaConexao }>();
  api.get.mockResolvedValue({ data: connections });
  api.post.mockResolvedValue({ data: { ok: true } })
    .mockImplementationOnce(() => reportsRequest.promise)
    .mockImplementationOnce(() => archiveRequest.promise);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ListaDeConexoes initialData={connections} canWrite />
    </QueryClientProvider>,
  );
  const reportsButton = screen.getAllByRole("button", { name: "Testar" })[0]!;
  const archiveButton = screen.getAllByRole("button", { name: "Testar" })[1]!;

  fireEvent.click(reportsButton);
  expect(reportsButton).toBeDisabled();
  fireEvent.click(archiveButton);
  expect(archiveButton).toBeDisabled();
  expect(reportsButton).toBeDisabled();

  await act(async () => archiveRequest.resolve({ data: { ok: true } }));
  await waitFor(() => expect(archiveButton).toBeEnabled());
  expect(reportsButton).toBeDisabled();
  expect(reportsButton).toHaveTextContent("Testando…");
  fireEvent.click(reportsButton);
  expect(api.post.mock.calls).toEqual([
    ["/api/v1/external-db/connections/reports/test", {}],
    ["/api/v1/external-db/connections/archive/test", {}],
  ]);

  await act(async () => reportsRequest.reject(new Error("503")));
  await waitFor(() => expect(reportsButton).toBeEnabled());
});
