import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { GET } from "./route";

const { readSettings, rpc } = vi.hoisted(() => ({
  readSettings: vi.fn(),
  rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org-a", supabase: { rpc } }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: readSettings }) }) }),
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function request() {
  return GET(new NextRequest("http://localhost/api/v1/metrics/atrito"));
}

it("does not publish a default threshold when reading the settings fails", async () => {
  readSettings.mockResolvedValueOnce({ data: null, error: { message: "settings timeout" } });
  const response = await request();
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ error: { code: "internal_error" } });
  expect(rpc).not.toHaveBeenCalled();
});

it.each([
  { settings: {}, hours: 72 },
  { settings: { atrito: { abandono_horas: 24 } }, hours: 24 },
])("uses $hours hours after a successful read", async ({ settings, hours }) => {
  readSettings.mockResolvedValueOnce({ data: { settings }, error: null });
  const response = await request();
  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("fn_atrito_metrics", expect.objectContaining({ p_abandono_horas: hours }));
  expect((await response.json()).data.regua.abandono_horas).toBe(hours);
});
