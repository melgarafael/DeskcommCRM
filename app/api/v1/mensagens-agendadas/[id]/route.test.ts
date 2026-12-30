// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "../route";
import { PATCH } from "./route";

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org" }, user: { id: "operator" } }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));

const id = "11111111-1111-4111-8111-111111111111";
const rule = {
  recorrencia: "diaria",
  inicio_local: "2026-09-05T00:30",
  intervalo_dias: null,
  termino_local: null,
  tz: "America/Santiago",
};
// The old scheduler already processed September 6 at 23:30 on September 5.
const stored = { id, ...rule, conversation_id: "chat", scheduled_at: "2026-09-07T03:30:00+00:00" };
const db = createClient("http://database.test", "test-key", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (input, init) => {
      if (init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body));
        return Response.json([{ id, status: "agendada", scheduled_at: patch.scheduled_at }]);
      }
      const columns = new URL(String(input)).searchParams.get("select")?.split(",");
      return Response.json([Object.fromEntries(Object.entries(stored).filter(([key]) => columns?.includes(key)))]);
    },
  },
});

afterEach(() => vi.useRealTimers());

it.each([
  ["editing only the text keeps the next day", rule.inicio_local, "2026-09-07T03:30:00Z"],
  ["changing the time can bring the next send forward", "2026-09-05T01:45", "2026-09-06T04:45:00Z"],
  ["February 29 is accepted in a leap year", "2028-02-29T09:00", "2028-02-29T12:00:00Z"],
])("%s", async (_, start, expected) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-06T03:45:00Z"));
  const request = new NextRequest("http://localhost/api/v1/mensagens-agendadas/" + id, {
    method: "PATCH",
    body: JSON.stringify({ ...rule, inicio_local: start, body: "Updated reminder" }),
  });
  const response = await PATCH(request, { params: Promise.resolve({ id }) });
  expect(response.status).toBe(200);
  expect(new Date((await response.json()).data.scheduled_at)).toEqual(new Date(expected));
});

it.each([
  ["inicio_local", "2026-09-31T09:00"],
  ["inicio_local", "2026-10-01T09:60"],
  ["inicio_local", "2026-10-01T09:00Z"],
  ["termino_local", "2027-02-29T09:00"],
])("rejects an invalid local time in %s (%s)", async (field, value) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-06T03:45:00Z"));
  const request = new NextRequest("http://localhost/api/v1/mensagens-agendadas/" + id, {
    method: "PATCH",
    body: JSON.stringify({ ...rule, body: "Updated reminder", [field]: value }),
  });
  const response = await PATCH(request, { params: Promise.resolve({ id }) });
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({
    error: { code: "validation_failed", details: [{ path: field, message: "data_local_invalida" }] },
  });
});

it("returns a validation error for an unknown time zone on a one-time schedule", async () => {
  const request = new NextRequest("http://localhost/api/v1/mensagens-agendadas", {
    method: "POST",
    body: JSON.stringify({
      ...rule,
      conversation_id: id,
      recorrencia: "nenhuma",
      inicio_local: "2030-10-01T09:00",
      tz: "America/Asunción",
      body: "A reminder",
    }),
  });
  const response = await POST(request);
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({
    error: { code: "validation_failed", details: [{ path: "tz", message: "fuso_invalido" }] },
  });
});
