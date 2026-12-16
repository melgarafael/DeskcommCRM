import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { executeActivitySchema } from "@/lib/cadence/types";
import { markActivityDone, skipActivity, rescheduleActivity } from "@/lib/cadence/advance";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id: activityId } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const parsed = executeActivitySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos.", 422, { requestId, headers });

  const admin = createAdminClient();
  const { action } = parsed.data;

  if (action === "done") {
    const result = await markActivityDone(
      admin,
      org,
      activityId,
      actorUserId,
      parsed.data.result,
    );

    if (!result.ok)
      return fail(result.error, result.error, 400, { requestId, headers });

    await audit({
      action: "cadencia.activity_done",
      organizationId: org,
      actorUserId,
      actorApiTokenId: auth.apiTokenId ?? null,
      resourceType: "cadence_activity",
      resourceId: activityId,
      metadata: { finished: result.finished },
      requestId,
    });

    return ok(result, { requestId, headers });
  }

  if (action === "skip") {
    const result = await skipActivity(admin, org, activityId);
    if (!result.ok)
      return fail(result.error, result.error, 400, { requestId, headers });

    await audit({
      action: "cadencia.activity_skipped",
      organizationId: org,
      actorUserId,
      actorApiTokenId: auth.apiTokenId ?? null,
      resourceType: "cadence_activity",
      resourceId: activityId,
      metadata: {},
      requestId,
    });

    return ok(result, { requestId, headers });
  }

  if (action === "reschedule") {
    if (!parsed.data.reschedule_to)
      return fail("validation_failed", "reschedule_to obrigatorio.", 422, {
        requestId,
        headers,
      });

    const result = await rescheduleActivity(admin, org, activityId, parsed.data.reschedule_to);
    if (!result.ok)
      return fail(result.error, result.error, 400, { requestId, headers });

    await audit({
      action: "cadencia.activity_rescheduled",
      organizationId: org,
      actorUserId,
      actorApiTokenId: auth.apiTokenId ?? null,
      resourceType: "cadence_activity",
      resourceId: activityId,
      metadata: { reschedule_to: parsed.data.reschedule_to },
      requestId,
    });

    return ok(result, { requestId, headers });
  }

  return fail("validation_failed", "Acao invalida.", 422, { requestId, headers });
}
