import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, { requestId, resource: "cadences", role: "admin", scope: "mcp:read" });
  if (!auth.ok) return auth.response;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.from("adaptive_rules").select("*").eq("organization_id", auth.organizationId).eq("is_active", true).order("priority", { ascending: true });
    if (error) return fail("internal", error.message, 500, requestId);
    return ok({ rules: data ?? [] });
  } catch (err) {
    return fail("internal", err instanceof Error ? err.message : "Erro", 500, requestId);
  }
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, { requestId, resource: "cadences", role: "admin", scope: "mcp:write" });
  if (!auth.ok) return auth.response;
  try {
    const body = await req.json();
    const { trigger_event, action, action_params, cadence_id, priority } = body;
    if (!trigger_event || !action) return fail("validation", "trigger_event e action obrigatorios", 400, requestId);
    const admin = createAdminClient();
    const { data, error } = await admin.from("adaptive_rules").insert({ organization_id: auth.organizationId, trigger_event, action, action_params: action_params ?? {}, cadence_id: cadence_id ?? null, priority: priority ?? 0, is_active: true }).select().single();
    if (error) return fail("internal", error.message, 500, requestId);
    await audit({ action: "cadencia.adaptive_rule_triggered", actor_type: "user", actor_id: auth.userId, organization_id: auth.organizationId, metadata: { trigger_event, rule_action: action } });
    return ok(data, { status: 201 });
  } catch (err) {
    return fail("internal", err instanceof Error ? err.message : "Erro", 500, requestId);
  }
}
