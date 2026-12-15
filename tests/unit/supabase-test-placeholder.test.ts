import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

it("rejects each Supabase placeholder read once, without retrying a blocked request", async () => {
  const request = vi.fn(globalThis.fetch);
  const client = createClient("https://test-placeholder.invalid", "test-placeholder-anon-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: request },
  });

  const results = await Promise.all([
    client.from("contacts").select("id"),
    client.from("contacts").select("id", { head: true }),
  ]);

  for (const result of results) {
    expect(result.status).toBe(0);
    expect(result.error?.message).toContain("fetch failed");
  }
  expect(request).toHaveBeenCalledTimes(2);
});
