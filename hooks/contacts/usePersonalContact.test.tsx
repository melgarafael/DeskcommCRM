/**
 * Marcar/desmarcar pessoal tem de mexer no badge das abas (#6473).
 *
 * A lista já era invalidada (`["conversations"]`), mas a contagem das abas
 * (`["conversation-counts"]`) só corrigia no próximo poll de 30 s: o operador
 * marcava um contato pessoal e o número da aba de trabalho continuava
 * contando aquela conversa. A migration 9765 moveu o corte para o campo
 * calculado no banco; este teste trava a invalidação que faz o badge
 * refazer a contagem imediatamente.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";

import { useMarkPersonalContact, useUnmarkPersonalContact } from "./usePersonalContact";

vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { post: vi.fn(), delete: vi.fn() },
}));

function wrapperCom(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
  vi.mocked(apiClient.delete).mockResolvedValue({ data: {} });
});

describe("useMarkPersonalContact", () => {
  it("invalida a contagem das abas junto com a lista", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const invalidar = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useMarkPersonalContact("ct-1"), {
      wrapper: wrapperCom(qc),
    });

    result.current.mutate();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversations"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversation-counts"] });
  });
});

describe("useUnmarkPersonalContact", () => {
  it("invalida a contagem das abas junto com a lista", async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const invalidar = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useUnmarkPersonalContact("ct-1"), {
      wrapper: wrapperCom(qc),
    });

    result.current.mutate();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversations"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversation-counts"] });
  });
});
