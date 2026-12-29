import { afterEach, expect, it, vi } from "vitest";
import { NuvemshopApiClient } from "./api-client";
import { comLimiteDaLoja } from "./limite-de-requisicoes";

const client = new NuvemshopApiClient({ storeId: "123", accessToken: "test-token" });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps successful webhook deletion without a response body", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

  await expect(client.deleteWebhook(42)).resolves.toBeUndefined();
});

it("preserves the status and classification of an empty error response", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 429 })));

  await expect(client.getStore()).rejects.toMatchObject({
    name: "NuvemshopApiError",
    status: 429,
    code: "rate_limited",
    body: "",
  });
});

function pendingUntilAbort<T>(signal: AbortSignal | null | undefined) {
  let cancel = () => {};
  const promise = new Promise<T>((_resolve, reject) => {
    cancel = () => reject(new Error("test finished"));
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  return { promise, cancel };
}

it("ends a stalled request and lets the next request for the same store run", async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  let cancel = () => {};
  const store = { id: 123, name: "Test store" };
  const fetcher = vi.fn<typeof fetch>()
    .mockImplementationOnce((_url, options) => {
      const pending = pendingUntilAbort<Response>(options?.signal);
      cancel = pending.cancel;
      return pending.promise;
    })
    .mockResolvedValueOnce(new Response(JSON.stringify(store)));
  vi.stubGlobal("fetch", fetcher);

  const first = comLimiteDaLoja("timeout-test-store", () => client.getStore());
  const firstResult = first.catch((error: unknown) => error);
  const second = comLimiteDaLoja("timeout-test-store", () => client.getStore(), async () => {});
  try {
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(deadline.signal);

    deadline.abort(new DOMException("Request timed out", "TimeoutError"));

    await expect(firstResult).resolves.toMatchObject({ name: "NuvemshopApiError", status: 0, code: "network_error" });
    await expect(second).resolves.toEqual(store);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    cancel();
    await Promise.allSettled([firstResult, second]);
  }
});

it("uses the request deadline while reading a stalled response body", async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  let cancel = () => {};
  const text = vi.fn<(signal: AbortSignal | null | undefined) => Promise<string>>((signal) => {
    const pending = pendingUntilAbort<string>(signal);
    cancel = pending.cancel;
    return pending.promise;
  });
  const fetcher = vi.fn<typeof fetch>(async (_url, options) => ({
    status: 200,
    ok: true,
    text: () => text(options?.signal),
  }) as Response);
  vi.stubGlobal("fetch", fetcher);

  const result = client.getStore().catch((error: unknown) => error);
  try {
    await vi.waitFor(() => expect(text).toHaveBeenCalledTimes(1));
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(text).toHaveBeenCalledWith(deadline.signal);

    deadline.abort(new DOMException("Response body timed out", "TimeoutError"));

    await expect(result).resolves.toMatchObject({ name: "NuvemshopApiError", status: 0, code: "network_error" });
  } finally {
    cancel();
    await result;
  }
});
