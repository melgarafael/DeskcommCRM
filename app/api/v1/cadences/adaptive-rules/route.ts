import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

const VALID_TRIGGERS = [
  "email_opened", "email_not_opened", "whatsapp_replied",
  "whatsapp_not_replied", "call_no_answer", "call_connected",
] as const;

const VALID_ACTIONS = [
  "shorten_interval", "switch_channel", "skip_step", "add_step", "pause",
] as const;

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
  const { data, error } = await admin
    .from("adaptive_rules")
    .select("*")
    .eq("organization_id", org)
    .order("priority", { ascending: true });

  if (error) {
    return fail("internal", "Erro ao listar regras adaptativas.", 500, { requestId, headers });
  }

  return ok(data, { requestId, headers });
}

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
    typeof body.trigger_event !== "string" ||
    typeof body.action !== "string" ||
    !VALID_TRIGGERS.includes(body.trigger_event) ||
    !VALID_ACTIONS.includes(body.action)
  ) {
    return fail(
      "validation_failed",
      `Campos obrigatorios: trigger_event (${VALID_TRIGGERS.join("|")}), action (${VALID_ACTIONS.join("|")}).`,
      422,
      { requestId, headers },
    );
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("adaptive_rules")
    .insert({
      organization_id: org,
      cadence_id: body.cadence_id ?? null,
      trigger_event: body.trigger_event,
      condition: body.condition ?? null,
      action: body.action,
      action_params: body.action_params ?? {},
      priority: body.priority ?? 1,
      is_active: body.is_active ?? true,
    })
    .select()
    .single();

  if (error) {
    return fail("internal", "Erro ao criar regra adaptativa.", 500, { requestId, headers });
  }

  await audit({
    action: "cadencia.regra_adaptativa_criada",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "adaptive_rule",
    resourceId: data.id,
    metadata: { trigger_event: body.trigger_event, rule_action: body.action },
    requestId,
  });

  return ok(data, { requestId, headers });
}
