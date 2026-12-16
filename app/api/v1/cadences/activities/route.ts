import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";
import { LABELS } from "@/lib/cadence/constants";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const url = new URL(req.url);
  const assignedTo = url.searchParams.get("assigned_to");
  const status = url.searchParams.get("status") ?? "pending";
  const activityType = url.searchParams.get("activity_type");
  const dateFrom = url.searchParams.get("date_from");
  const dateTo = url.searchParams.get("date_to");
  const limit = Math.min(Number(url.searchParams.get("limit") ?? "100"), 500);
  const offset = Number(url.searchParams.get("offset") ?? "0");

  let query = admin
    .from("cadence_activities")
    .select(
      `*,
      cadence_steps!inner(
        day_number, activity_type, is_automatic,
        cadences!inner(id, name, type, priority)
      ),
      cadence_enrollments!inner(
        lead_id, contact_id, status
      )`,
      { count: "exact" },
    )
    .eq("organization_id", org)
    .eq("status", status)
    .order("scheduled_for", { ascending: true })
    .range(offset, offset + limit - 1);

  if (assignedTo) query = query.eq("assigned_to", assignedTo);
  if (activityType) query = query.eq("cadence_steps.activity_type", activityType);
  if (dateFrom) query = query.gte("scheduled_for", dateFrom);
  if (dateTo) query = query.lte("scheduled_for", dateTo);

  const { data, count, error } = await query;

  if (error)
    return fail("internal", "Erro ao listar atividades.", 500, { requestId, headers });

  return ok({ data, total: count ?? 0, labels: LABELS }, { requestId, headers });
}
