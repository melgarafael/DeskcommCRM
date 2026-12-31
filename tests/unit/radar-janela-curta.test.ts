import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/leads/at-risk/route";
import type { RadarDeRisco } from "@/lib/leads/radar-de-risco";

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    org: { orgId: "org", role: "manager" },
    user: { idioma: "pt-BR" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => db }));

const now = new Date("2026-10-01T12:00:00Z");

function lead(stage: string, hours: number) {
  return {
    id: `${stage}-${hours}`,
    stage_id: stage,
    owner_agent_id: null,
    contact_id: null,
    last_activity_at: new Date(now.getTime() - hours * 3_600_000).toISOString(),
  };
}

// Exercise the route's query defaults and the shared radar together.
const db = createClient("http://127.0.0.1:54321", "test-only", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (url) => {
      const table = new URL(String(url)).pathname.split("/").pop();
      if (table === "crm_stages") {
        return Response.json([
          { id: "short", expected_duration_hours: 4 },
          { id: "long", expected_duration_hours: 48 },
          { id: "default", expected_duration_hours: null },
        ]);
      }
      if (table === "crm_leads") {
        return Response.json([
          lead("short", 3),
          lead("short", 4),
          lead("short", 5),
          lead("short", 13),
          lead("default", 23),
          lead("default", 24),
          lead("long", 25),
          lead("long", 48),
        ]);
      }
      return Response.json([]);
    },
  },
});

afterEach(() => vi.useRealTimers());

async function radar(query = ""): Promise<RadarDeRisco> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const response = await GET(new NextRequest(`http://localhost/api/v1/leads/at-risk${query}`));
  expect(response.status).toBe(200);
  return (await response.json()).data;
}

describe("GET /leads/at-risk on a pipeline with mixed stage windows", () => {
  it("includes short windows at their own threshold without advancing other stages", async () => {
    const { items, counts } = await radar();
    expect(items.map((item) => item.id)).toEqual([
      "short-13",
      "long-48",
      "default-24",
      "short-5",
      "short-4",
    ]);
    expect(counts).toEqual({ critico: 1, em_risco: 4, em_voo: 0 });
  });

  it("keeps an explicit 24-hour minimum even on a four-hour stage", async () => {
    const { items } = await radar("?min_hours=24");
    expect(items.map((item) => item.id)).toEqual(["long-48", "default-24"]);
  });
});
