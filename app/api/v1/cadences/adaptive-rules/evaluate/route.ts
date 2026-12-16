import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateAdaptiveRules } from "@/lib/cadence/adaptive-rules";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

const VALID_EVENTS = [
  "email_opened", "email_not_opened", "whatsapp_replied",
  "whatsapp_not_replied", "call_no_answer", "call_connected",
] as const;

type TriggerEvent = (typeof VALID_EVENTS)[number];

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (
    !body ||
    typeof body.enrollment_id !== "string" ||
    typeof body.event !== "string" ||
    !VALID_EVENTS.includes(body.event)
  ) {
    return fail(
      "validation_failed",
      `Campos obrigatorios: enrollment_id, event (${VALID_EVENTS.join("|")}).`,
      422,
      { requestId, headers },
    );
  }

  const admin = createAdminClient();
  const result = await evaluateAdaptiveRules(admin, org, body.enrollment_id, body.event as TriggerEvent);

  if (!result.ok) {
    return fail("internal", result.error, 500, { requestId, headers });
  }

  await audit({
    action: "cadencia.regra_adaptativa_executada",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence_enrollment",
    resourceId: body.enrollment_id,
    metadata: { event: body.event, actions_executed: result.actionsExecuted },
    requestId,
  });

  return ok(result, { requestId, headers });
}
