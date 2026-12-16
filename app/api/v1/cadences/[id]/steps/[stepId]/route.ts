import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { updateStepSchema } from "@/lib/cadence/types";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; stepId: string }> },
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
  const { id, stepId } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const parsed = updateStepSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos.", 422, { requestId, headers });

  const admin = createAdminClient();

  const { data: cadence } = await admin
    .from("cadences")
    .select("id")
    .eq("id", id)
    .eq("organization_id", org)
    .single();
  if (!cadence)
    return fail("not_found", "Cadencia nao encontrada.", 404, { requestId, headers });

  const { data, error } = await admin
    .from("cadence_steps")
    .update(parsed.data)
    .eq("id", stepId)
    .eq("cadence_id", id)
    .select()
    .single();

  if (error || !data)
    return fail("not_found", "Passo nao encontrado.", 404, { requestId, headers });

  await audit({
    action: "cadencia.step_updated",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence_step",
    resourceId: stepId,
    metadata: { cadence_id: id, ...parsed.data },
    requestId,
  });

  return ok(data, { requestId, headers });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; stepId: string }> },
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
  const { id, stepId } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const admin = createAdminClient();

  const { data: cadence } = await admin
    .from("cadences")
    .select("id")
    .eq("id", id)
    .eq("organization_id", org)
    .single();
  if (!cadence)
    return fail("not_found", "Cadencia nao encontrada.", 404, { requestId, headers });

  const { error } = await admin
    .from("cadence_steps")
    .delete()
    .eq("id", stepId)
    .eq("cadence_id", id);

  if (error) return fail("internal", "Erro ao remover passo.", 500, { requestId, headers });

  await audit({
    action: "cadencia.step_deleted",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence_step",
    resourceId: stepId,
    metadata: { cadence_id: id },
    requestId,
  });

  return ok({ deleted: true }, { requestId, headers });
}
