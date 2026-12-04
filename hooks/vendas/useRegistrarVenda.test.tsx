/**
 * A MESMA TENTATIVA DE VENDA LEVA A MESMA CHAVE.
 *
 * A resposta pode se perder depois de a venda ser gravada: a tela mostra erro e
 * a pessoa tenta de novo. Com a mesma `Idempotency-Key`, o servidor devolve a
 * venda já gravada em vez de criar outra. Confirmada a venda, a chave é
 * esquecida — a mesma compra feita de novo é uma venda nova.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { apiClient } from "@/lib/api/client";

import { useRegistrarVenda, type NovaVenda } from "./useVendasRegistradas";

const VENDA: NovaVenda = {
  lead_id: "22222222-2222-4222-8222-222222222222",
  valor_cents: 18_000,
  data: "2026-11-20",
  tags: [],
};

function montar() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, ...renderHook(() => useRegistrarVenda(), { wrapper }) };
}

/** A chave enviada na n-ésima chamada. */
const chaveDaChamada = (n: number) =>
  (vi.mocked(apiClient.post).mock.calls[n]![2] as { idempotencyKey: string }).idempotencyKey;

beforeEach(() => vi.mocked(apiClient.post).mockReset());

describe("useRegistrarVenda", () => {
  it("depois de um erro, tentar de novo (mesmo reabrindo a janela) reenvia a mesma chave", async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("rede caiu"));
    vi.mocked(apiClient.post).mockResolvedValue({ data: { id: "v1" } } as never);

    const primeira = montar();
    await act(() => primeira.result.current.mutateAsync(VENDA).catch(() => undefined));
    primeira.unmount();
    const segunda = montar();
    await act(() => segunda.result.current.mutateAsync(VENDA));

    expect(chaveDaChamada(1)).toBe(chaveDaChamada(0));
  });

  it("confirmada a venda, a mesma compra de novo usa chave nova", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: { id: "v1" } } as never);
    const { result } = montar();
    const venda = { ...VENDA, valor_cents: 25_000 };

    await act(() => result.current.mutateAsync(venda));
    await act(() => result.current.mutateAsync(venda));

    expect(chaveDaChamada(1)).not.toBe(chaveDaChamada(0));
  });

  it("outro valor é outra venda: chave diferente, mesmo sem confirmação da anterior", async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("rede caiu"));
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("rede caiu"));
    const { result } = montar();

    await act(() => result.current.mutateAsync({ ...VENDA, valor_cents: 100 }).catch(() => undefined));
    await act(() => result.current.mutateAsync({ ...VENDA, valor_cents: 200 }).catch(() => undefined));

    expect(chaveDaChamada(1)).not.toBe(chaveDaChamada(0));
  });

  it("no erro a lista é relida: a venda pode ter sido gravada", async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("rede caiu"));
    const { qc, result } = montar();
    const relida = vi.spyOn(qc, "invalidateQueries");

    await act(() => result.current.mutateAsync({ ...VENDA, valor_cents: 300 }).catch(() => undefined));

    expect(relida).toHaveBeenCalledWith({ queryKey: ["vendas"] });
  });
});
