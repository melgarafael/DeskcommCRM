import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, beforeEach, vi } from "vitest";
import type { ReactNode } from "react";

import { useAdminTenantsTodos } from "./useAdminTenants";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));

beforeEach(() => {
  get.mockReset();
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function tenant(id: string) {
  return { id, slug: id, display_name: id.toUpperCase() };
}

describe("useAdminTenantsTodos", () => {
  it("percorre o cursor até o fim: o seletor não fica só com a primeira página", async () => {
    get
      .mockResolvedValueOnce({
        data: [tenant("a")],
        meta: { has_more: true, cursor: "c1" },
      })
      .mockResolvedValueOnce({
        data: [tenant("b")],
        meta: { has_more: true, cursor: "c2" },
      })
      .mockResolvedValueOnce({ data: [tenant("c")], meta: { has_more: false, cursor: null } });

    const { result } = renderHook(() => useAdminTenantsTodos(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(get).toHaveBeenCalledTimes(3);
    // A segunda chamada precisa carregar o cursor da primeira — sem ele, a
    // rota devolveria a primeira página de novo e o laço repetiria os mesmos 30.
    expect(get.mock.calls[1]?.[0]).toContain("cursor=c1");
    expect(get.mock.calls[2]?.[0]).toContain("cursor=c2");
  });

  it("para na primeira página quando não há mais", async () => {
    get.mockResolvedValueOnce({ data: [tenant("a")], meta: { has_more: false, cursor: null } });

    const { result } = renderHook(() => useAdminTenantsTodos(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
