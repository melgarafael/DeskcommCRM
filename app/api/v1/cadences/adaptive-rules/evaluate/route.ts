import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateAdaptiveRules } from "@/lib/cadence/adaptive-rules";
import type { TriggerEvent } from "@/lib/cadence/adaptive-rules";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, { requestId, resource: "cadences", role: "admin", scope: "mcp:write" });
  if (!auth.ok) return auth.response;
  try {
    const body = await req.json();
    const { enrollment_id, event } = body;
    if (!enrollment_id || !event) return fail("validation", "enrollment_id e event obrigatorios", 400, requestId);
    const admin = createAdminClient();
    const result = await evaluateAdaptiveRules(admin, auth.organizationId, enrollment_id, event as TriggerEvent);
    await audit({ action: "cadencia.adaptive_rule_triggered", actor_type: "user", actor_id: auth.userId, organization_id: auth.organizationId, metadata: { enrollment_id, event, actions: result.actions_executed } });
    return ok(result);
  } catch (err) {
    return fail("internal", err instanceof Error ? err.message : "Erro ao avaliar regras", 500, requestId);
  }
}
