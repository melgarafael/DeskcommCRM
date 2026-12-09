import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: (...args: unknown[]) => get(...args) },
}));

import { useMembrosDoGrupo } from "./useMembrosDoGrupo";

describe("useMembrosDoGrupo (#5879)", () => {
  it("guarda a lista FORA do prefixo das listas paginadas de conversas", async () => {
    const membros = [{ jid: "111@lid", nome: "Carla" }];
    get.mockResolvedValueOnce({ data: membros });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useMembrosDoGrupo("conv-1", true), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(membros));

    // O realtime e a recarga varrem ["conversations"] lendo `.pages`: tudo o que
    // mora ali tem de ser lista paginada, senão a varredura lança no meio.
    for (const [, dado] of qc.getQueriesData<{ pages?: unknown[] }>({ queryKey: ["conversations"] })) {
      expect(Array.isArray(dado?.pages)).toBe(true);
    }
    expect(get).toHaveBeenCalledWith("/api/v1/conversations/conv-1/group-members");
  });
});
