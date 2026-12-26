import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/leads/at-risk/route";

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    org: { orgId: "sample-org", role: "manager" },
    user: { idioma: "pt-BR" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => db }));

const now = new Date("2026-12-01T12:00:00Z");
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const archived = "33333333-3333-4333-8333-333333333333";

function lead(id: string, pipeline_id: string, hours: number) {
  return {
    id,
    pipeline_id,
    title: id,
    status: "open",
    organization_id: "sample-org",
    contact_id: null as string | null,
    owner_agent_id: null as string | null,
    stage_id: "stage",
    last_activity_at: new Date(now.getTime() - hours * 3_600_000).toISOString(),
  };
}

const candidates = [
  ...Array.from({ length: 500 }, (_, i) => lead(`critical-${i}`, a, 96)),
  lead("needs-attention", b, 48),
  lead("recent", b, 3),
  { ...lead("planned-follow-up", b, 80), contact_id: "contact", owner_agent_id: "agent" },
  { ...lead("other-org", b, 85), organization_id: "another-org" },
  lead("archived", archived, 200),
];
const tables: Record<string, Array<Record<string, unknown>>> = {
  crm_leads: candidates,
  crm_pipelines: [{ id: archived, organization_id: "sample-org", is_archived: true }],
  crm_stages: [{ id: "stage", organization_id: "sample-org", expected_duration_hours: null }],
  cron_jobs: [{
    contact_id: "contact",
    organization_id: "sample-org",
    kind: "at",
    enabled: true,
    next_run_at: "2026-12-02T12:00:00Z",
  }],
};

const requests: URL[] = [];
const db = createClient("http://postgrest.invalid", "test-only", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      const table = url.pathname.split("/").at(-1)!;
      // Apply equality predicates before the scan cap, as PostgREST does.
      const rows = (tables[table] ?? []).filter((row) =>
        [...url.searchParams].every(([column, value]) => {
          if (value.startsWith("eq.")) return String(row[column]) === value.slice(3);
          if (column === "pipeline_id" && value.startsWith("not.in.")) {
            return !value.slice(8, -1).split(",").includes(String(row[column]));
          }
          return true;
        }),
      );
      const limit = url.searchParams.get("limit");
      return Response.json(limit === null ? rows : rows.slice(0, Number(limit)));
    },
  },
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  requests.length = 0;
});

afterEach(() => vi.useRealTimers());

function request(query = "") {
  return GET(new NextRequest(`http://localhost/api/v1/leads/at-risk${query}`));
}

it("keeps the organization radar's first 50 items and auxiliary reads", async () => {
  const response = await request();
  expect(response.status).toBe(200);
  const { data } = await response.json();
  expect(data.items.map((row: { id: string }) => row.id)).toEqual(candidates.slice(0, 50).map((row) => row.id));
  expect(data.total).toBe(500);
  expect(data.sem_proximo_passo).toEqual([]);
  expect(requests.some((url) => url.pathname.endsWith("/demandas"))).toBe(true);
});

it("keeps the existing limit and idle-time query parameters on the full report", async () => {
  const report = await request("?limit=2&min_hours=90");
  expect(report.status).toBe(200);
  const { data } = await report.json();
  expect(data.items.map((row: { id: string }) => row.id)).toEqual(["critical-0", "critical-1"]);
  expect(data.total).toBe(500);

  const noMatches = await request("?limit=2&min_hours=100");
  expect(noMatches.status).toBe(200);
  expect((await noMatches.json()).data).toMatchObject({ items: [], total: 0 });

  expect((await request("?limit=201")).status).toBe(422);
});

it("scopes candidates before the 500-row scan and gives the board only cooling IDs", async () => {
  const response = await request(`?pipeline_id=${b}`);
  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual(["needs-attention"]);
  const leadRead = requests.find((url) => url.pathname.endsWith("/crm_leads"));
  expect(leadRead?.searchParams.get("pipeline_id")).toBe(`eq.${b}`);
  expect(leadRead?.searchParams.get("organization_id")).toBe("eq.sample-org");
  expect(requests.some((url) => url.pathname.endsWith("/cron_jobs"))).toBe(true);
  const tablesRead = requests.map((url) => url.pathname.split("/").at(-1));
  for (const table of ["contacts", "conversations", "ai_agents", "demandas", "crm_proposals"]) {
    expect(tablesRead).not.toContain(table);
  }
});

it("returns badge IDs after position 50 within the same pipeline", async () => {
  const response = await request(`?pipeline_id=${a}`);
  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual(candidates.slice(0, 500).map((row) => row.id));
});

it("keeps archived pipelines out of the scoped radar and rejects invalid IDs", async () => {
  const archivedResponse = await request(`?pipeline_id=${archived}`);
  expect(archivedResponse.status).toBe(200);
  expect((await archivedResponse.json()).data).toEqual([]);
  requests.length = 0;
  expect((await request("?pipeline_id=invalid")).status).toBe(422);
  expect(requests).toEqual([]);
});
