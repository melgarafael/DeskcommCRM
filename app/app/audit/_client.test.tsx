import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuditClient } from "./_client";

vi.mock("@/hooks/audit/useAuditQuery", () => ({
  useAuditQuery: () => ({
    data: {
      pages: [
        { data: [{ id: "1", created_at: "2026-12-01T00:00:00Z", action: "primeiro.evento" }] },
        { data: [{ id: "2", created_at: "2026-12-02T00:00:00Z", action: "segundo.evento" }] },
      ],
    },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

afterEach(cleanup);

it("navega pelas páginas sem juntar os eventos nem prometer um total desconhecido", () => {
  render(<AuditClient />);
  expect(screen.getByText("primeiro.evento")).toBeInTheDocument();
  expect(screen.queryByText("segundo.evento")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(screen.getByText("segundo.evento")).toBeInTheDocument();
  expect(screen.queryByText("primeiro.evento")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(screen.getByText("primeiro.evento")).toBeInTheDocument();
});
