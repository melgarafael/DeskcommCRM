import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import type { CadenceActivityRow } from "@/lib/cadence/types";
import { LABELS } from "@/lib/cadence/constants";

export async function advanceEnrollment(
  admin: SupabaseClient,
  organizationId: string,
  enrollmentId: string,
): Promise<{ finished: boolean; next_activity: CadenceActivityRow | null }> {
  const { data: pending } = await admin
    .from("cadence_activities")
    .select("*")
    .eq("enrollment_id", enrollmentId)
    .eq("organization_id", organizationId)
    .eq("status", "pending")
    .order("scheduled_for", { ascending: true })
    .limit(1);

  const { count: doneCount } = await admin
    .from("cadence_activities")
    .select("id", { count: "exact", head: true })
    .eq("enrollment_id", enrollmentId)
    .eq("organization_id", organizationId)
    .in("status", ["done", "skipped"]);

  const nextActivity = pending?.[0] as CadenceActivityRow | undefined;

  if (!nextActivity) {
    await admin
      .from("cadence_enrollments")
      .update({
        status: "finished",
        finished_at: new Date().toISOString(),
        current_step_id: null,
        next_activity_at: null,
        completed_steps: doneCount ?? 0,
        updated_at: new Date().toISOString(),
      })
      .eq("id", enrollmentId)
      .eq("organization_id", organizationId);

    return { finished: true, next_activity: null };
  }

  await admin
    .from("cadence_enrollments")
    .update({
      status: "in_progress",
      current_step_id: nextActivity.step_id,
      next_activity_at: nextActivity.scheduled_for,
      completed_steps: doneCount ?? 0,
      updated_at: new Date().toISOString(),
    })
    .eq("id", enrollmentId)
    .eq("organization_id", organizationId);

  return { finished: false, next_activity: nextActivity };
}

interface MarkDoneResult {
  ok: true;
  next_activity: CadenceActivityRow | null;
  finished: boolean;
}

export async function markActivityDone(
  admin: SupabaseClient,
  organizationId: string,
  activityId: string,
  userId: string | null,
  result?: Record<string, unknown>,
): Promise<MarkDoneResult | { ok: false; error: string }> {
  const { data: activity, error: fetchErr } = await admin
    .from("cadence_activities")
    .select("*, cadence_steps!inner(activity_type, cadences!inner(name))")
    .eq("id", activityId)
    .eq("organization_id", organizationId)
    .single();

  if (fetchErr || !activity) {
    return { ok: false, error: "activity_not_found" };
  }

  if (activity.status !== "pending" && activity.status !== "sending") {
    return { ok: false, error: "activity_not_pending" };
  }

  const { error: updateErr } = await admin
    .from("cadence_activities")
    .update({
      status: "done",
      executed_at: new Date().toISOString(),
      result: result ?? null,
    })
    .eq("id", activityId)
    .eq("organization_id", organizationId);

  if (updateErr) {
    return { ok: false, error: "update_failed" };
  }

  const stepData = activity.cadence_steps as Record<string, unknown>;
  const actType = String(stepData?.activity_type ?? "atividade");
  const cadenceName =
    (stepData?.cadences as Record<string, unknown>)?.name ?? "cadencia";

  emitLeadActivity(admin, {
    organizationId,
    leadId: activity.lead_id,
    contactId: activity.contact_id ?? null,
    type: "note",
    sourceModule: "cadence",
    sourceId: activityId,
    actor: userId
      ? { type: "user" as const, id: userId }
      : { type: "webhook_source" as const, id: "cadence-worker" },
    reason: `${LABELS[actType] ?? actType} concluido na cadencia "${cadenceName}"`,
  }).catch((err: unknown) => {
    logger.warn("cadence.emit_activity_failed", {
      activityId,
      error: err instanceof Error ? err.message : "unknown",
    });
  });

  const advanced = await advanceEnrollment(
    admin,
    organizationId,
    activity.enrollment_id,
  );

  return {
    ok: true,
    next_activity: advanced.next_activity,
    finished: advanced.finished,
  };
}

export async function skipActivity(
  admin: SupabaseClient,
  organizationId: string,
  activityId: string,
): Promise<{ ok: true; finished: boolean } | { ok: false; error: string }> {
  const { data: activity, error: fetchErr } = await admin
    .from("cadence_activities")
    .select("enrollment_id, status")
    .eq("id", activityId)
    .eq("organization_id", organizationId)
    .single();

  if (fetchErr || !activity) {
    return { ok: false, error: "activity_not_found" };
  }
  if (activity.status !== "pending") {
    return { ok: false, error: "activity_not_pending" };
  }

  await admin
    .from("cadence_activities")
    .update({ status: "skipped", executed_at: new Date().toISOString() })
    .eq("id", activityId)
    .eq("organization_id", organizationId);

  const advanced = await advanceEnrollment(
    admin,
    organizationId,
    activity.enrollment_id,
  );

  return { ok: true, finished: advanced.finished };
}

export async function rescheduleActivity(
  admin: SupabaseClient,
  organizationId: string,
  activityId: string,
  newDate: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { data: activity, error: fetchErr } = await admin
    .from("cadence_activities")
    .select("enrollment_id, status")
    .eq("id", activityId)
    .eq("organization_id", organizationId)
    .single();

  if (fetchErr || !activity) {
    return { ok: false, error: "activity_not_found" };
  }
  if (activity.status !== "pending") {
    return { ok: false, error: "activity_not_pending" };
  }

  await admin
    .from("cadence_activities")
    .update({ scheduled_for: newDate })
    .eq("id", activityId)
    .eq("organization_id", organizationId);

  const { data: nextPending } = await admin
    .from("cadence_activities")
    .select("scheduled_for")
    .eq("enrollment_id", activity.enrollment_id)
    .eq("organization_id", organizationId)
    .eq("status", "pending")
    .order("scheduled_for", { ascending: true })
    .limit(1)
    .single();

  if (nextPending) {
    await admin
      .from("cadence_enrollments")
      .update({
        next_activity_at: nextPending.scheduled_for,
        updated_at: new Date().toISOString(),
      })
      .eq("id", activity.enrollment_id)
      .eq("organization_id", organizationId);
  }

  return { ok: true };
}
