import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function PATCH(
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
  const { id } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body) {
    return fail("validation_failed", "Body vazio.", 422, { requestId, headers });
  }

  const allowedFields: Record<string, unknown> = {};
  if (body.trigger_event !== undefined) allowedFields.trigger_event = body.trigger_event;
  if (body.action !== undefined) allowedFields.action = body.action;
  if (body.action_params !== undefined) allowedFields.action_params = body.action_params;
  if (body.condition !== undefined) allowedFields.condition = body.condition;
  if (body.priority !== undefined) allowedFields.priority = body.priority;
  if (body.is_active !== undefined) allowedFields.is_active = body.is_active;
  if (body.cadence_id !== undefined) allowedFields.cadence_id = body.cadence_id;
  allowedFields.updated_at = new Date().toISOString();

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("adaptive_rules")
    .update(allowedFields)
    .eq("id", id)
    .eq("organization_id", org)
    .select()
    .single();

  if (error || !data) {
    return fail("not_found", "Regra nao encontrada.", 404, { requestId, headers });
  }

  await audit({
    action: "cadencia.regra_adaptativa_atualizada",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "adaptive_rule",
    resourceId: id,
    metadata: { fields: Object.keys(allowedFields).filter((k) => k !== "updated_at") },
    requestId,
  });

  return ok(data, { requestId, headers });
}

export async function DELETE(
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
  const { id } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const admin = createAdminClient();
  const { error } = await admin
    .from("adaptive_rules")
    .delete()
    .eq("id", id)
    .eq("organization_id", org);

  if (error) {
    return fail("internal", "Erro ao remover regra.", 500, { requestId, headers });
  }

  await audit({
    action: "cadencia.regra_adaptativa_removida",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "adaptive_rule",
    resourceId: id,
    metadata: {},
    requestId,
  });

  return ok({ deleted: true }, { requestId, headers });
}
