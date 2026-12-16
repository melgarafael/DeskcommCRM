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
        day_number, activity_type, is_automatic, instructions, notes,
        cadences!inner(id, name, type, priority),
        activity_templates(name, body, instructions, subject)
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

  const leadIds = [...new Set((data ?? []).map((a: Record<string, unknown>) => (a.cadence_enrollments as Record<string, unknown>)?.lead_id).filter(Boolean))] as string[];
  const contactIds = [...new Set((data ?? []).map((a: Record<string, unknown>) => (a.cadence_enrollments as Record<string, unknown>)?.contact_id).filter(Boolean))] as string[];

  const [leadsRes, contactsRes] = await Promise.all([
    leadIds.length > 0
      ? admin.from("crm_leads").select("id, name, company_name").in("id", leadIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    contactIds.length > 0
      ? admin.from("contacts").select("id, name, display_name, email, phone_number").in("id", contactIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
  ]);

  const leadsMap = new Map((leadsRes.data ?? []).map((l: Record<string, unknown>) => [l.id as string, l]));
  const contactsMap = new Map((contactsRes.data ?? []).map((c: Record<string, unknown>) => [c.id as string, c]));

  const enriched = (data ?? []).map((a: Record<string, unknown>) => {
    const enrollment = a.cadence_enrollments as Record<string, unknown> | null;
    return {
      ...a,
      lead: leadsMap.get(enrollment?.lead_id as string) ?? null,
      contact: contactsMap.get(enrollment?.contact_id as string) ?? null,
    };
  });

  return ok({ data: enriched, total: count ?? 0, labels: LABELS }, { requestId, headers });
}
