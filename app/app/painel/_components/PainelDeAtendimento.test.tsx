import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { PainelDeAtendimento } from "./PainelDeAtendimento";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: "org-a", timezone: "America/Sao_Paulo" } }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({ useAutomaticoAtivo: () => ({ data: false }) }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({ useChannelSessions: () => ({ data: [] }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function openPanel(time: string) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(time));
  const message = new Date(Date.now() - 60_000).toISOString();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(apiClient.get).mockImplementation(async (path) => {
    if (path.includes("cases")) return { data: { open_count: 0 } };
    if (path.includes("closed_since")) {
      return { data: [{ id: "closed", status: "closed", service_closed_at: message }] };
    }
    if (path.includes("comando")) return { data: [] };
    return { data: [{ id: "waiting", status: "open", last_inbound_at: message }] };
  });
  render(
    <QueryClientProvider client={client}>
      <PainelDeAtendimento />
    </QueryClientProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(100));
}

it("advances the waiting time even if polling keeps returning the same conversations", async () => {
  await openPanel("2026-12-15T14:00:05Z");
  expect(screen.getByText("esperando há 1 min")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(screen.getByText("esperando há 3 min")).toBeTruthy();
});

it("moves the closing cutoff to the organization's new day without operator input", async () => {
  await openPanel("2026-12-16T02:59:05Z");
  expect(screen.queryByText("Nada encerrado hoje ainda.")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  const cutoffs = vi.mocked(apiClient.get).mock.calls
    .map(([path]) => new URL(path, "http://localhost").searchParams.get("closed_since"))
    .filter(Boolean);
  expect(cutoffs).toEqual(["2026-12-15T03:00:00.000Z", "2026-12-16T03:00:00.000Z"]);
  expect(screen.getByText("Nada encerrado hoje ainda.")).toBeTruthy();
});
