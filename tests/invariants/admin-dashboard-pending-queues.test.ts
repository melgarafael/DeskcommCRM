import { NextRequest } from "next/server";
import { Pool } from "pg";
import { afterAll, expect, it, vi } from "vitest";
import { GET } from "@/app/api/v1/admin/dashboard/kpis/route";

const port = Number(process.env.TEST_DB_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Run with pnpm test:db");
const pool = new Pool({
  host: "127.0.0.1",
  port,
  user: "postgres",
  password: "postgres",
  database: "postgres",
});
afterAll(() => pool.end());

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({ requirePlatformAdmin: async () => ({}) }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => pool }));
// Leave unrelated PostgREST metrics empty. Both SQL reads go to the test database.
vi.mock("@/lib/supabase/admin", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    createAdminClient: () =>
      createClient("http://127.0.0.1:1", "test", { global: { fetch: async () => Response.json([]) } }),
  };
});

it("counts full pending queues across tenants before applying the dashboard limit", async () => {
  await pool.query(`
    insert into public.organizations (slug, legal_name, display_name)
    select 'queue-' || i, 'Store ' || i, 'Store ' || i from generate_series(1, 3) i;

    insert into public.channel_sessions (organization_id, waha_session_name, webhook_secret_encrypted)
    select id, slug, decode('00', 'hex') from public.organizations where slug like 'queue-%';

    insert into public.contacts (organization_id, display_name)
    select o.id, 'Contact ' || i from public.organizations o
    cross join lateral generate_series(1, case when o.slug = 'queue-1' then 2051 else 51 end) i
    where o.slug like 'queue-%';

    insert into public.conversations (organization_id, contact_id, channel_session_id, status)
    select c.organization_id, c.id, s.id,
           case when s.waha_session_name = 'queue-3' and c.display_name = 'Contact 51'
                then 'closed' else 'pending' end
      from public.contacts c
      join public.channel_sessions s on s.organization_id = c.organization_id
     where s.waha_session_name like 'queue-%';
  `);

  const response = await GET(new NextRequest("http://localhost/api/v1/admin/dashboard/kpis"));
  expect(response.status).toBe(200);
  expect((await response.json()).data.alerts).toMatchObject([
    { tenant_name: "Store 1", message: "2051 conversas pendentes sem atendimento" },
    { tenant_name: "Store 2", message: "51 conversas pendentes sem atendimento" },
  ]);
});
