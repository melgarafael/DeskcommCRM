/**
 * Storage redaction queue — drains `storage_redaction_queue` rows enqueued by
 * the cascade RPC and removes the underlying objects from Supabase Storage.
 *
 * Reads pending rows and records each removal outcome. A later tick can retry
 * a pending row if recording its outcome fails after the object was removed.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { isMediaPathInOrganization } from "@/lib/messaging/media/upload-validation";

export interface DrainStats {
  attempted: number;
  deleted: number;
  failed: number;
  skipped: number;
}

interface QueueRow {
  id: string;
  organization_id: string;
  bucket: string;
  object_path: string;
  attempts: number;
}

const MAX_ATTEMPTS = 3;
const DEFAULT_BATCH = 50;

/**
 * Pull up to `limit` pending rows and process them sequentially.
 *
 * Caller responsibility: throttle invocation via cron. The function returns
 * after one batch — repeat invocation drains the rest.
 */
export async function drainStorageRedactionQueue(
  opts: { limit?: number } = {},
): Promise<DrainStats> {
  const admin = createAdminClient();
  const limit = opts.limit ?? DEFAULT_BATCH;

  const stats: DrainStats = { attempted: 0, deleted: 0, failed: 0, skipped: 0 };

  const { data: rows, error } = await admin
    .from("storage_redaction_queue")
    .select("id, organization_id, bucket, object_path, attempts")
    .eq("status", "pending")
    .order("enqueued_at", { ascending: true })
    .limit(limit);

  if (error) {
    logger.error("[lgpd-redact-worker] queue select failed", {
      error_message: error.message,
    });
    throw new Error(`storage_redaction_queue_read_failed: ${error.message}`);
  }

  const queueRows = (rows ?? []) as QueueRow[];

  for (const row of queueRows) {
    stats.attempted++;
    const nextAttempts = row.attempts + 1;

    let status: "deleted" | "skipped" | "pending" | "failed" = "deleted";
    let errorMessage: string | null = null;

    if (!isMediaPathInOrganization(row.object_path, row.organization_id)) {
      status = "skipped";
      errorMessage = "path_outside_organization";
      logger.warn("[lgpd-redact-worker] caminho fora da organização; não removido", {
        queue_id: row.id,
        organization_id: row.organization_id,
      });
    } else {
      try {
        const { error: removeErr } = await admin.storage.from(row.bucket).remove([row.object_path]);
        if (removeErr) {
          if (!/not\s+found|not_found|no such/i.test(removeErr.message ?? "")) {
            throw new Error(removeErr.message || "storage_remove_failed");
          }
          status = "skipped";
          errorMessage = "object_not_found";
        }
      } catch (err) {
        const terminal = nextAttempts >= MAX_ATTEMPTS;
        status = terminal ? "failed" : "pending";
        errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        logger.warn("[lgpd-redact-worker] media remove failed", {
          queue_id: row.id,
          organization_id: row.organization_id,
          attempts: nextAttempts,
          terminal,
        });
      }
    }

    const { error: writeError } = await admin
      .from("storage_redaction_queue")
      .update({
        status,
        attempts: nextAttempts,
        processed_at: status === "pending" ? null : new Date().toISOString(),
        error_message: errorMessage,
      })
      .eq("organization_id", row.organization_id)
      .eq("id", row.id);
    if (writeError) throw new Error(`storage_redaction_queue_write_failed: ${writeError.message}`);
    if (status !== "pending") stats[status]++;
  }

  return stats;
}
