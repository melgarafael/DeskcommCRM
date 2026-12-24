// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

import { enviarPushAoUsuario } from "@/lib/notifications/web_push";
import { GET } from "./route";

let admin: SupabaseClient;
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/cron/piso-ocioso", () => ({ recursoOcioso: async () => false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/organizacao/operante", () => ({ idsDeOrgsParadas: async () => [] }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/notifications/web_push", () => ({ enviarPushAoUsuario: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function run(minutes: number[], overdue = false) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T09:00:00Z"));
  const owner = "51520000-0000-4000-8000-000000000001";
  const tasks = minutes.map((offset, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    title: "Call back",
    status: "pending",
    due_date: new Date(Date.now() + offset * 60_000).toISOString(),
    organization_id: "org",
    assigned_to: owner,
  }));
  const inbox: unknown[] = [];
  admin = createClient("http://database.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const { pathname, searchParams } = new URL(String(input));
        if (pathname.endsWith("/crm_tasks")) {
          // Apply both date bounds before the limit, as PostgREST does.
          const rows = tasks.filter(({ due_date }) => searchParams.getAll("due_date").every((filter) => {
            const [op] = filter.split(".");
            const edge = filter.slice(filter.indexOf(".") + 1);
            if (op === "gt") return due_date > edge;
            if (op === "gte") return due_date >= edge;
            if (op === "lte") return due_date <= edge;
            return true;
          }));
          return Response.json(rows.slice(0, Number(searchParams.get("limit"))));
        }
        if (pathname.includes("/auth/")) {
          return Response.json({ id: owner, user_metadata: { lembretes_de_tarefa: { task_overdue: overdue } } });
        }
        if (pathname.endsWith("/user_organizations")) {
          return Response.json([{ organization_id: "org", user_id: owner }]);
        }
        if (init?.method === "POST") {
          inbox.push(JSON.parse(String(init.body)));
          return new Response(null, { status: 201 });
        }
        if (String(input).length > 8192) return new Response(null, { status: 414 });
        return Response.json([]);
      },
    },
  });
  const response = await GET(new NextRequest("http://localhost/api/v1/cron/task-reminder"));
  expect(response.status).toBe(200);
  return { inbox, tasks, result: (await response.json()).data };
}

it("still notifies an upcoming task when recent overdue tasks fill a batch", async () => {
  const { inbox, tasks, result } = await run([...Array(200).fill(-60), 30]);
  expect(result).toMatchObject({ examinadas: 201, avisadas: 1 });
  expect(inbox).toEqual([expect.objectContaining({ ref_id: tasks[200]!.id, kind: "task_due" })]);
  expect(enviarPushAoUsuario).toHaveBeenCalledTimes(1);
});

it("includes the exact deadline once and bounds each window independently", async () => {
  const { inbox, result } = await run([0, ...Array(201).fill(120)], true);
  expect(result).toMatchObject({ examinadas: 201, avisadas: 1 });
  expect(inbox).toEqual([expect.objectContaining({ kind: "task_overdue" })]);
});

it("keeps the history lookup within the gateway URL limit when both windows fill up", async () => {
  const { result } = await run([...Array(200).fill(-60), ...Array(200).fill(120)]);
  expect(result).toMatchObject({ examinadas: 400, avisadas: 0 });
});
