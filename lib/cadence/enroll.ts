import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";

const ACTIVE_STATUSES = ["waiting_start", "in_progress", "paused"];

interface EnrollParams {
  admin: SupabaseClient;
  organizationId: string;
  cadenceId: string;
  leadId: string;
  contactId?: string | null;
  assignedTo?: string | null;
  startDate?: string;
  enrolledBy?: string | null;
}

type EnrollResult =
  | { ok: true; enrollment_id: string; activities_count: number }
  | { ok: false; error: string; cadence_name?: string };

export async function enrollLead(params: EnrollParams): Promise<EnrollResult> {
  const {
    admin,
    organizationId,
    cadenceId,
    leadId,
    contactId = null,
    assignedTo = null,
    startDate,
    enrolledBy = null,
  } = params;

  const { data: cadence, error: cadenceErr } = await admin
    .from("cadences")
    .select("id, name, status")
    .eq("id", cadenceId)
    .eq("organization_id", organizationId)
    .single();

  if (cadenceErr || !cadence) {
    return { ok: false, error: "cadence_not_found" };
  }
  if (cadence.status !== "ativa") {
    return { ok: false, error: "cadence_not_active" };
  }

  const { data: existing } = await admin
    .from("cadence_enrollments")
    .select("id, cadences!inner(name)")
    .eq("organization_id", organizationId)
    .eq("lead_id", leadId)
    .in("status", ACTIVE_STATUSES)
    .limit(1)
    .maybeSingle();

  if (existing) {
    const name =
      (existing as Record<string, unknown>).cadences &&
      typeof (existing as Record<string, unknown>).cadences === "object"
        ? ((existing as Record<string, unknown>).cadences as Record<string, unknown>)?.name
        : null;
    return {
      ok: false,
      error: "lead_already_enrolled",
      cadence_name: String(name ?? "outra cadencia"),
    };
  }

  const { data: enrollment, error: insertErr } = await admin
    .from("cadence_enrollments")
    .insert({
      organization_id: organizationId,
      cadence_id: cadenceId,
      lead_id: leadId,
      contact_id: contactId,
      enrolled_by: enrolledBy,
      assigned_to: assignedTo,
      status: "waiting_start",
    })
    .select("id")
    .single();

  if (insertErr || !enrollment) {
    logger.error("cadence.enroll_insert_failed", {
      organizationId,
      cadenceId,
      leadId,
      error: insertErr?.message,
    });
    return { ok: false, error: "enroll_failed" };
  }

  const { data: rpcResult, error: rpcErr } = await admin.rpc(
    "generate_cadence_activities",
    {
      p_enrollment_id: enrollment.id,
      p_organization_id: organizationId,
      p_lead_id: leadId,
      p_contact_id: contactId,
      p_cadence_id: cadenceId,
      p_assigned_to: assignedTo,
      p_start_date: startDate ?? new Date().toISOString(),
    },
  );

  if (rpcErr) {
    logger.error("cadence.generate_activities_failed", {
      organizationId,
      enrollmentId: enrollment.id,
      error: rpcErr.message,
    });
    return { ok: false, error: "generate_activities_failed" };
  }

  const activitiesCount = typeof rpcResult === "number" ? rpcResult : 0;

  logger.info("cadence.lead_enrolled", {
    organizationId,
    cadenceId,
    leadId,
    enrollmentId: enrollment.id,
    activitiesCount,
  });

  return { ok: true, enrollment_id: enrollment.id, activities_count: activitiesCount };
}

interface UnenrollParams {
  admin: SupabaseClient;
  organizationId: string;
  enrollmentId: string;
  outcome: "lost" | "finished";
  lossReason?: string;
}

export async function unenrollLead(
  params: UnenrollParams,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { admin, organizationId, enrollmentId, outcome, lossReason } = params;

  const { error: updateErr } = await admin
    .from("cadence_enrollments")
    .update({
      status: outcome,
      loss_reason: outcome === "lost" ? (lossReason ?? null) : null,
      finished_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", enrollmentId)
    .eq("organization_id", organizationId)
    .in("status", ACTIVE_STATUSES);

  if (updateErr) {
    return { ok: false, error: "unenroll_failed" };
  }

  await admin
    .from("cadence_activities")
    .update({ status: "skipped" })
    .eq("enrollment_id", enrollmentId)
    .eq("organization_id", organizationId)
    .eq("status", "pending");

  logger.info("cadence.lead_unenrolled", {
    organizationId,
    enrollmentId,
    outcome,
  });

  return { ok: true };
}
