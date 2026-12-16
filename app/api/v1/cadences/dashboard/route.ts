import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

function countBusinessDays(start: Date, end: Date): number {
  let count = 0;
  const cur = new Date(start);
  while (cur <= end) {
    const day = cur.getDay();
    if (day !== 0 && day !== 6) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return Math.max(count, 1);
}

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
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;
  const admin = createAdminClient();

  const url = new URL(req.url);
  const periodStart = url.searchParams.get("period_start");
  const periodEnd = url.searchParams.get("period_end");
  const filterUserId = url.searchParams.get("user_id");

  if (!periodStart || !periodEnd) {
    return fail("validation_failed", "period_start e period_end sao obrigatorios.", 422, {
      requestId,
      headers,
    });
  }

  const startDate = new Date(periodStart);
  const endDate = new Date(periodEnd);
  const todayStr = new Date().toISOString().slice(0, 10);

  let enrollmentsQuery = admin
    .from("cadence_enrollments")
    .select("id, status, assigned_to")
    .eq("organization_id", org)
    .gte("created_at", periodStart)
    .lte("created_at", periodEnd);

  if (filterUserId) {
    enrollmentsQuery = enrollmentsQuery.eq("assigned_to", filterUserId);
  }

  const { data: enrollments, error: enrollErr } = await enrollmentsQuery;
  if (enrollErr)
    return fail("internal", "Erro ao buscar enrollments.", 500, { requestId, headers });

  let activitiesQuery = admin
    .from("cadence_activities")
    .select("id, status, executed_at, assigned_to")
    .eq("organization_id", org)
    .eq("status", "done");

  if (filterUserId) {
    activitiesQuery = activitiesQuery.eq("assigned_to", filterUserId);
  }

  const { data: allDoneActivities, error: actErr } = await activitiesQuery
    .gte("executed_at", periodStart)
    .lte("executed_at", periodEnd);

  if (actErr)
    return fail("internal", "Erro ao buscar atividades.", 500, { requestId, headers });

  let todayActivitiesQuery = admin
    .from("cadence_activities")
    .select("id, assigned_to")
    .eq("organization_id", org)
    .eq("status", "done")
    .gte("executed_at", todayStr + "T00:00:00Z")
    .lte("executed_at", todayStr + "T23:59:59Z");

  if (filterUserId) {
    todayActivitiesQuery = todayActivitiesQuery.eq("assigned_to", filterUserId);
  }

  const { data: todayActivities, error: todayErr } = await todayActivitiesQuery;
  if (todayErr)
    return fail("internal", "Erro ao buscar atividades de hoje.", 500, { requestId, headers });

  const opportunities = (enrollments ?? []).filter((e) => e.status === "won").length;
  const leadsFinished = (enrollments ?? []).filter((e) =>
    ["won", "lost", "finished"].includes(e.status),
  ).length;
  const conversionRate = leadsFinished > 0 ? (opportunities / leadsFinished) * 100 : 0;
  const activitiesToday = (todayActivities ?? []).length;
  const activitiesTotal = (allDoneActivities ?? []).length;
  const businessDays = countBusinessDays(startDate, endDate);
  const avgDailyActivities = activitiesTotal / businessDays;

  const currentMonth = new Date().toISOString().slice(0, 7) + "-01";
  let goalsQuery = admin
    .from("sdr_goals")
    .select("*")
    .eq("organization_id", org)
    .eq("month", currentMonth);

  if (filterUserId) {
    goalsQuery = goalsQuery.eq("user_id", filterUserId);
  }

  const { data: goals } = await goalsQuery;

  const rankingMap = new Map<
    string,
    { user_id: string; leads_finished: number; activities: number; opportunities: number }
  >();

  for (const e of enrollments ?? []) {
    if (!e.assigned_to) continue;
    if (!rankingMap.has(e.assigned_to)) {
      rankingMap.set(e.assigned_to, {
        user_id: e.assigned_to,
        leads_finished: 0,
        activities: 0,
        opportunities: 0,
      });
    }
    const r = rankingMap.get(e.assigned_to)!;
    if (["won", "lost", "finished"].includes(e.status)) r.leads_finished++;
    if (e.status === "won") r.opportunities++;
  }

  for (const a of allDoneActivities ?? []) {
    if (!a.assigned_to) continue;
    if (!rankingMap.has(a.assigned_to)) {
      rankingMap.set(a.assigned_to, {
        user_id: a.assigned_to,
        leads_finished: 0,
        activities: 0,
        opportunities: 0,
      });
    }
    rankingMap.get(a.assigned_to)!.activities++;
  }

  const ranking = Array.from(rankingMap.values())
    .map((r) => ({
      ...r,
      conversion_rate: r.leads_finished > 0 ? (r.opportunities / r.leads_finished) * 100 : 0,
    }))
    .sort((a, b) => b.activities - a.activities);

  await audit({
    action: "cadencia.dashboard_viewed",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence",
    resourceId: null,
    metadata: { period_start: periodStart, period_end: periodEnd },
    requestId,
  });

  return ok(
    {
      opportunities,
      leads_finished: leadsFinished,
      conversion_rate: Math.round(conversionRate * 100) / 100,
      activities_today: activitiesToday,
      activities_total: activitiesTotal,
      avg_daily_activities: Math.round(avgDailyActivities * 100) / 100,
      goals: goals ?? [],
      ranking,
    },
    { requestId, headers },
  );
}
