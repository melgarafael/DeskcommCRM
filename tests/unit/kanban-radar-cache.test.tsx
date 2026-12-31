import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

import { useAtRiskLeads, useCoolingLeadIds } from "@/hooks/leads/useAtRiskLeads";
import { apiClient } from "@/lib/api/client";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));

it("isolates each Kanban from the global radar and from another pipeline's cached badges", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const global = { items: [{ id: "global-deal" }] };
  vi.mocked(apiClient.get).mockImplementation(async (path) => {
    if (path === "/api/v1/leads/at-risk") return { data: global };
    const id = new URL(path, "http://test.invalid").searchParams.get("pipeline_id");
    return { data: [`${id}-deal`] };
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const { result, rerender } = renderHook(
    ({ pipelineId }) => ({ radar: useAtRiskLeads(), kanban: useCoolingLeadIds(pipelineId) }),
    { initialProps: { pipelineId: "a" }, wrapper },
  );
  await waitFor(() => expect(result.current.kanban.data).toEqual(["a-deal"]));
  await waitFor(() => expect(result.current.radar.data).toEqual(global));

  rerender({ pipelineId: "b" });
  expect(result.current.kanban.data).toBeUndefined();
  await waitFor(() => expect(result.current.kanban.data).toEqual(["b-deal"]));
  expect(result.current.radar.data).toEqual(global);

  rerender({ pipelineId: "a" });
  expect(result.current.kanban.data).toEqual(["a-deal"]);
  expect(apiClient.get).toHaveBeenCalledTimes(3);
});
