import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CapturasTab } from "./CapturasTab";

vi.mock("@/hooks/webhooks/useWebhookSources", () => ({ useWebhookSources: () => ({ data: { data: [] } }) }));
vi.mock("./CapturaDetail", () => ({ CapturaDetail: () => null }));
vi.mock("@/hooks/webhooks/useLeadCaptures", () => ({
  useLeadCaptures: () => ({
    data: { pages: [
      { data: [{ id: "1", captured_name: "Primeira Pessoa", received_at: "2026-12-01T00:00:00Z", outcome: "criado" }] },
      { data: [{ id: "2", captured_name: "Segunda Pessoa", received_at: "2026-12-02T00:00:00Z", outcome: "criado" }] },
    ] },
    isLoading: false, isError: false, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn(),
  }),
}));
afterEach(cleanup);
it("mostra apenas a página selecionada e permite voltar", () => {
  render(<CapturasTab />);
  expect(screen.getByText("Primeira Pessoa")).toBeInTheDocument();
  expect(screen.queryByText("Segunda Pessoa")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(screen.getByText("Segunda Pessoa")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(screen.getByText("Primeira Pessoa")).toBeInTheDocument();
});
