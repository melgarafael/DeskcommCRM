import { afterEach, expect, it, vi } from "vitest";
import { NuvemshopApiClient } from "./api-client";

const client = new NuvemshopApiClient({ storeId: "123", accessToken: "test-token" });

afterEach(() => vi.unstubAllGlobals());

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
