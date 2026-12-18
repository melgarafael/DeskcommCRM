import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LgpdAdminClient } from "./_client";

const mocks = vi.hoisted(() => ({ erro: false, refetch: vi.fn() }));
vi.mock("@/hooks/useAdminLGPDRequests", () => ({
  useAdminLGPDRequests: () => ({
    data: { pages: [{ data: [{ id: "a" }] }, { data: [{ id: "b" }] }] },
    isLoading: false,
    isError: mocks.erro,
    refetch: mocks.refetch,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));
vi.mock("@/components/admin/lgpd/LgpdRiskBanner", () => ({ LgpdRiskBanner: () => null }));
vi.mock("@/components/admin/lgpd/LgpdRequestsTable", () => ({
  LgpdRequestsTable: ({ data }: { data: Array<{ id: string }> }) => (
    <div>
      {data.map((r) => (
        <p key={r.id}>{r.id}</p>
      ))}
    </div>
  ),
  LgpdRequestsTableSkeleton: () => null,
}));
afterEach(cleanup);
it("navega por cursor sem juntar solicitações de páginas diferentes", () => {
  render(<LgpdAdminClient />);
  expect(screen.getByText("a")).toBeInTheDocument();
  expect(screen.queryByText("b")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(screen.getByText("b")).toBeInTheDocument();
  expect(screen.queryByText("a")).not.toBeInTheDocument();
});

it("mostra a falha de leitura e permite tentar novamente", () => {
  mocks.erro = true;
  render(<LgpdAdminClient />);
  expect(screen.getByRole("alert")).toHaveTextContent("Erro ao carregar solicitações.");
  fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  expect(mocks.refetch).toHaveBeenCalledOnce();
  mocks.erro = false;
});
