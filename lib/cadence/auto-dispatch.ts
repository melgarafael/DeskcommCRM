import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { sendEmail } from "@/lib/email/roteador";
import { renderTemplate, fetchAndBuildContext } from "@/lib/cadence/template-render";
import { advanceEnrollment } from "@/lib/cadence/advance";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import {
  MAX_RETRY_COUNT,
  RETRY_DELAYS_MS,
  WHATSAPP_WINDOW_START_HOUR,
  WHATSAPP_WINDOW_END_HOUR,
  BATCH_SIZE,
} from "@/lib/cadence/constants";

interface PendingActivity {
  id: string;
  enrollment_id: string;
  step_id: string;
  lead_id: string;
  contact_id: string | null;
  organization_id: string;
  assigned_to: string | null;
  scheduled_for: string;
  retry_count: number;
  step_activity_type: string;
  step_template_id: string | null;
  cadence_id: string;
}

export function isWithinWhatsAppWindow(): boolean {
  const nowUtc = new Date();
  const brtHour = (nowUtc.getUTCHours() - 3 + 24) % 24;
  return brtHour >= WHATSAPP_WINDOW_START_HOUR && brtHour < WHATSAPP_WINDOW_END_HOUR;
}

export function nextBusinessDayAt8h(): Date {
  const now = new Date();
  const brt = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  brt.setUTCHours(8 + 3, 0, 0, 0);

  brt.setUTCDate(brt.getUTCDate() + 1);
  const dayOfWeek = brt.getUTCDay();
  if (dayOfWeek === 6) brt.setUTCDate(brt.getUTCDate() + 2);
  else if (dayOfWeek === 0) brt.setUTCDate(brt.getUTCDate() + 1);

  return brt;
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchPendingActivities(admin: SupabaseClient): Promise<PendingActivity[]> {
  const { data, error } = await admin.rpc("_cadence_pending_auto_activities", {
    p_limit: BATCH_SIZE,
  });

  if (error || !data) {
    const { data: fallback, error: fbErr } = await admin
      .from("cadence_activities")
      .select(
        `id, enrollment_id, step_id, lead_id, contact_id, organization_id,
         assigned_to, scheduled_for, retry_count,
         cadence_steps!inner(activity_type, template_id),
         cadence_enrollments!inner(cadence_id)`,
      )
      .eq("is_automatic", true)
      .eq("status", "pending")
      .lt("scheduled_for", new Date().toISOString())
      .lt("retry_count", MAX_RETRY_COUNT)
      .order("scheduled_for", { ascending: true })
      .limit(BATCH_SIZE);

    if (fbErr || !fallback) {
      logger.error("cadence.auto_dispatch.fetch_failed", {
        error: fbErr?.message ?? error?.message,
      });
      return [];
    }

    return fallback.map((row: Record<string, unknown>) => {
      const step = row.cadence_steps as Record<string, unknown>;
      const enrollment = row.cadence_enrollments as Record<string, unknown>;
      return {
        id: row.id as string,
        enrollment_id: row.enrollment_id as string,
        step_id: row.step_id as string,
        lead_id: row.lead_id as string,
        contact_id: row.contact_id as string | null,
        organization_id: row.organization_id as string,
        assigned_to: row.assigned_to as string | null,
        scheduled_for: row.scheduled_for as string,
        retry_count: row.retry_count as number,
        step_activity_type: step.activity_type as string,
        step_template_id: step.template_id as string | null,
        cadence_id: enrollment.cadence_id as string,
      };
    });
  }

  return data as PendingActivity[];
}

async function markSending(admin: SupabaseClient, activityId: string): Promise<boolean> {
  const { data } = await admin
    .from("cadence_activities")
    .update({ status: "sending" })
    .eq("id", activityId)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();

  return !!data;
}

async function markDone(admin: SupabaseClient, activityId: string, result?: Record<string, unknown>) {
  await admin
    .from("cadence_activities")
    .update({
      status: "done",
      executed_at: new Date().toISOString(),
      result: result ?? null,
    })
    .eq("id", activityId);
}

async function markFailed(admin: SupabaseClient, activity: PendingActivity, reason: string) {
  const nextRetry = activity.retry_count + 1;
  if (nextRetry >= MAX_RETRY_COUNT) {
    await admin
      .from("cadence_activities")
      .update({
        status: "failed",
        failed_at: new Date().toISOString(),
        failure_reason: reason,
        retry_count: nextRetry,
      })
      .eq("id", activity.id);
    return;
  }

  const delayMs = RETRY_DELAYS_MS[Math.min(nextRetry - 1, RETRY_DELAYS_MS.length - 1)] ?? 300_000;
  const nextScheduled = new Date(Date.now() + delayMs).toISOString();

  await admin
    .from("cadence_activities")
    .update({
      status: "pending",
      failure_reason: reason,
      retry_count: nextRetry,
      scheduled_for: nextScheduled,
    })
    .eq("id", activity.id);
}

async function rescheduleWhatsApp(admin: SupabaseClient, activityId: string): Promise<void> {
  const next = nextBusinessDayAt8h();
  await admin
    .from("cadence_activities")
    .update({
      scheduled_for: next.toISOString(),
      status: "pending",
    })
    .eq("id", activityId);
}

async function processEmail(
  admin: SupabaseClient,
  activity: PendingActivity,
): Promise<{ ok: boolean; error?: string }> {
  if (!activity.step_template_id) {
    return { ok: false, error: "template_missing" };
  }

  const { data: template } = await admin
    .from("activity_templates")
    .select("subject, body")
    .eq("id", activity.step_template_id)
    .maybeSingle();

  if (!template) {
    return { ok: false, error: "template_not_found" };
  }

  const ctx = await fetchAndBuildContext(admin, activity.organization_id, activity.lead_id, activity.contact_id);

  const subject = renderTemplate(template.subject ?? "", ctx);
  const html = renderTemplate(template.body, ctx);
  const text = stripHtmlTags(html);

  if (!ctx.email) {
    return { ok: false, error: "contact_no_email" };
  }

  const result = await sendEmail({
    to: ctx.email,
    subject,
    html,
    text,
    tags: [{ name: "origem", value: "cadencia" }],
  });

  if (!result.ok) {
    return { ok: false, error: result.error ?? "send_failed" };
  }

  return { ok: true };
}

export async function processAutoActivities(
  admin: SupabaseClient,
): Promise<{ processed: number; failed: number; rescheduled: number }> {
  const stats = { processed: 0, failed: 0, rescheduled: 0 };

  const activities = await fetchPendingActivities(admin);
  if (activities.length === 0) return stats;

  logger.info("cadence.auto_dispatch.batch_start", { count: activities.length });

  for (const activity of activities) {
    try {
      if (activity.step_activity_type === "whatsapp" && !isWithinWhatsAppWindow()) {
        await rescheduleWhatsApp(admin, activity.id);
        stats.rescheduled++;
        continue;
      }

      const locked = await markSending(admin, activity.id);
      if (!locked) continue;

      let result: { ok: boolean; error?: string };

      if (activity.step_activity_type === "email") {
        result = await processEmail(admin, activity);
      } else if (activity.step_activity_type === "whatsapp") {
        logger.warn("cadence.auto_dispatch.whatsapp_stub", {
          activityId: activity.id,
          leadId: activity.lead_id,
        });
        result = { ok: true };
      } else {
        result = { ok: false, error: `unsupported_auto_type:${activity.step_activity_type}` };
      }

      if (result.ok) {
        await markDone(admin, activity.id, { via: activity.step_activity_type });
        stats.processed++;

        emitLeadActivity(admin, {
          organizationId: activity.organization_id,
          leadId: activity.lead_id,
          contactId: activity.contact_id,
          type: activity.step_activity_type === "email" ? "cadence_email_sent" : "cadence_whatsapp_sent",
          sourceModule: "cadence",
          sourceId: activity.id,
          actor: { type: "webhook_source" as const, id: "cadence-worker" },
          reason:
            activity.step_activity_type === "email"
              ? "E-mail enviado automaticamente pela cadencia"
              : "WhatsApp enviado automaticamente pela cadencia",
        }).catch((err) => {
          logger.warn("cadence.auto_dispatch.activity_emit_failed", {
            activityId: activity.id,
            error: err instanceof Error ? err.message : "unknown",
          });
        });
      } else {
        await markFailed(admin, activity, result.error ?? "unknown");
        stats.failed++;
      }

      await advanceEnrollment(admin, activity.organization_id, activity.enrollment_id).catch((err) => {
        logger.warn("cadence.auto_dispatch.advance_failed", {
          enrollmentId: activity.enrollment_id,
          error: err instanceof Error ? err.message : "unknown",
        });
      });
    } catch (err) {
      logger.error("cadence.auto_dispatch.activity_error", {
        activityId: activity.id,
        error: err instanceof Error ? err.message : "unknown",
      });
      await markFailed(admin, activity, "unhandled_error").catch(() => {});
      stats.failed++;
    }
  }

  logger.info("cadence.auto_dispatch.batch_done", stats);
  return stats;
}
